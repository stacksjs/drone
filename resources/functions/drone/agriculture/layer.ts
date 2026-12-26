import type { AgricultureCell, AgricultureLayer, AgricultureRun } from './types'
import type { SensorVector } from '../sensors/types'
import type { VolumeXY } from '../volumes/types'
import type { ParcelBounds } from './parcels'
import { createCalibratedCamera } from '../camera/calibrated'
import { nearestView } from '../mapping/nearest-view'
import { nedToGeodetic } from '../estimation/frames'
import { volumeBounds, volumeBoundsOverlap, volumeInsideRing } from '../volumes/geometry'
import { areaPieces, intersectPieces, piecesArea } from './parcels'
import { cachedAgricultureCalibration, validateAgricultureRun } from './evidence'
import { calibrateAgricultureImage } from './radiometry'

/** Area-weighted cell-centre samples from real retained raw bands, not an orthomosaic or reconstructed cell-wide crop measurement. */
export function processAgriculture(input: AgricultureRun): AgricultureLayer {
  return processValidatedAgriculture(validateAgricultureRun(input))
}
/** Process an already-validated agriculture run into area-weighted cell-centre samples. */
export function processValidatedAgriculture(run: AgricultureRun): AgricultureLayer {
  const config = run.plan.config, survey = config.survey
  const [northMinM, eastMinM, northMaxM, eastMaxM] = volumeBounds(survey.boundary), resolutionM = config.gridResolutionM
  const rows = Math.ceil((northMaxM - northMinM) / resolutionM), columns = Math.ceil((eastMaxM - eastMinM) / resolutionM)
  if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(columns) || rows < 1 || columns < 1 || rows * columns > 4096) throw new RangeError('Agriculture layer exceeds 4096 cells')
  const field = areaPieces(survey.boundary, survey.holes)
  function support(bounds: ParcelBounds, pieces = field) {
    const [n0, e0, n1, e1] = bounds
    if (n0 >= n1 || e0 >= e1 || !pieces.length) return 0
    return piecesArea(intersectPieces(pieces, [{ ring: [[n0, e0], [n1, e0], [n1, e1], [n0, e1]], weight: 1, bounds }]))
  }
  // Clip each parcel polygon to the field once, then each cell to the result.
  const shapes = config.parcels.map(parcel => {
    if (!('polygonM' in parcel)) return null
    const pieces = intersectPieces(field, areaPieces(parcel.polygonM))
    return { pieces, bounds: volumeBounds(parcel.polygonM) }
  })
  const camera = createCalibratedCamera(survey.calibration, survey.heldOut)
  const visibleById = new Map(run.survey.captures.map(capture => [capture.id, capture]))
  // One calibration per retained frame (reusing validation's cached calibration when available).
  const frames = run.captures.map(raw => ({ raw, visible: visibleById.get(raw.captureId)!, calibrated: cachedAgricultureCalibration(run, raw.captureId) ?? calibrateAgricultureImage(config.radiometry, raw.image, raw.capturedAtMs) }))
  const views = frames.filter(frame => frame.calibrated.qualified).map(frame => ({ ...frame.visible.pose, frame }))
  const parcels = config.parcels.map(parcel => ({ id: parcel.id, name: parcel.name, areaM2: 0, observedAreaM2: 0, weightedNdvi: 0 }))
  const cells: AgricultureCell[] = []
  let fieldAreaM2 = 0, observedAreaM2 = 0, weightedNdvi = 0
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const n1 = northMaxM - row * resolutionM, n0 = Math.max(northMinM, n1 - resolutionM), e0 = eastMinM + column * resolutionM, e1 = Math.min(eastMaxM, e0 + resolutionM)
    const north = (n0 + n1) / 2, east = (e0 + e1) / 2
    const positionM: SensorVector = [north, east, survey.terrain.downAtOriginM + survey.terrain.gradient[0] * north + survey.terrain.gradient[1] * east]
    const bounds: ParcelBounds = [n0, e0, n1, e1], areaM2 = support(bounds)
    const parcelAreas = config.parcels.map((parcel, i) => {
      if ('polygonM' in parcel) {
        const shape = shapes[i]!
        if (!volumeBoundsOverlap(bounds, shape.bounds)) return 0
        return support(bounds, shape.pieces)
      }
      return support([Math.max(n0, parcel.boundsM[0]), Math.max(e0, parcel.boundsM[1]), Math.min(n1, parcel.boundsM[2]), Math.min(e1, parcel.boundsM[3])])
    })
    const parcelIds = parcelAreas.flatMap((area, i) => area > 1e-10 ? [config.parcels[i]!.id] : [])
    const cell: AgricultureCell = { id: `cell-${row}-${column}`, positionM, geodetic: nedToGeodetic(positionM, survey.origin), areaM2, parcelIds, ndvi: null, bounds: null, redReflectance: null, nirReflectance: null, source: null, reason: 'uncovered' }
    // Partial support does not imply the centre is inside the clipped field. Such cells remain missing.
    const point: VolumeXY = [north, east]
    if (areaM2 > 1e-10 && volumeInsideRing(point, survey.boundary) && !survey.holes.some(hole => volumeInsideRing(point, hole))) {
      const { width, height } = survey.calibration.output
      const { selected } = nearestView(camera, views, positionM, width, height)
      if (selected) {
        const { view: { frame }, pixel } = selected, index = pixel[1] * frame.raw.image.width + pixel[0]
        cell.source = { captureId: frame.raw.captureId, pixel, positionSigmaM: frame.visible.pose.positionSigmaM }
        if (frame.calibrated.valid[index] === 1) {
          cell.ndvi = frame.calibrated.ndvi[index]!
          cell.bounds = [frame.calibrated.lower[index]!, frame.calibrated.upper[index]!]
          cell.redReflectance = frame.calibrated.red[index]!; cell.nirReflectance = frame.calibrated.nir[index]!
          cell.reason = 'valid'
        }
        else cell.reason = 'masked'
      }
    }
    fieldAreaM2 += areaM2
    if (cell.ndvi !== null) { observedAreaM2 += areaM2; weightedNdvi += areaM2 * cell.ndvi }
    for (let i = 0; i < parcels.length; i++) {
      const parcel = parcels[i]!, area = parcelAreas[i]!
      parcel.areaM2 += area
      if (cell.ndvi !== null) { parcel.observedAreaM2 += area; parcel.weightedNdvi += area * cell.ndvi }
    }
    cells.push(cell)
  }
  return { version: 1, visitId: run.visitId, grid: { northMinM, eastMinM, northMaxM, eastMaxM, rows, columns, resolutionM }, cells,
    parcels: parcels.map(parcel => ({ id: parcel.id, name: parcel.name, areaM2: parcel.areaM2, observedAreaM2: parcel.observedAreaM2, meanNdvi: parcel.observedAreaM2 > 0 ? parcel.weightedNdvi / parcel.observedAreaM2 : null, missingAreaM2: Math.max(0, parcel.areaM2 - parcel.observedAreaM2) })),
    fieldAreaM2, observedAreaM2, meanNdvi: observedAreaM2 > 0 ? weightedNdvi / observedAreaM2 : null, physicalAgronomyVerified: false,
    limitations: [
      'Grid-centre nearest-view sampling of retained calibrated raw bands using estimated capture poses. No truth lookup, interpolation, orthomosaic or reconstruction.',
      'Cell and parcel support areas are exactly clipped to the declared field and holes. A point sample is weighted by that support; it does not measure reflectance over the whole cell.',
      'Boundary edge cells may be smaller than the nominal resolution. Positive-area cells whose centre lies outside the field or inside a hole remain missing.',
      'Overlapping images contribute one nearest qualified view per cell, without double-counting area. A masked nearest pixel stays missing rather than silently selecting a different observation.',
      'NDVI bounds are conditional on declared panel, calibration, quantization and irradiance inputs. Pose, registration, terrain and unresolved within-cell variation remain separate limits.',
      'Missing, nodata and masked supports are retained without percentage scaling. Parcel means describe observed area-weighted samples only.',
      'All sampled materials contribute to summaries. No vegetation or animal segmentation removes mixed non-crop material from the field statistics.',
      'No crop health diagnosis, yield forecast, spray prescription, field radiometric accuracy or physical agronomy has been verified.',
    ] }
}
