import type { RigidBodyState } from '../controls/physics'
import type { SensorVector } from '../sensors/types'
import type { InspectionCapture, InspectionCaptureQuality, InspectionImage, InspectionPlan, InspectionRangePacket } from './types'
import { inspectionProjector, inspectionRotate } from './geometry'

/** Pure synthetic face texture sampled by ray intersection, not a defect detector. */
export function renderInspectionImage(plan: InspectionPlan, body: RigidBodyState, centerM?: SensorVector): InspectionImage {
  const { width, height } = plan.config.calibration.output
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 16 || height < 16 || width * height > 65536) throw new RangeError('Invalid inspection raster dimensions')
  const rgba = new Uint8Array(width * height * 4), thermalCentiKelvin = new Uint16Array(width * height)
  const camera = inspectionProjector(plan, body, centerM)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const index = y * width + x, hit = camera.project([x + .5, y + .5]), out = index * 4
    let r = 15, g = 23, b = 32
    if (hit) {
      const [u, v] = hit.uvM
      const hot = Math.abs(u - .4) <= .12 && Math.abs(v - .2) <= .12
      const central = Math.abs(u) < .08 || Math.abs(v) < .04
      const seam = Math.abs(((u + 10) % .4) - .2) < .014
      if (central) { r = 38; g = 49; b = 61 }
      else if (seam) { r = 95; g = 104; b = 113 }
      else { r = 180; g = 186; b = 190 }
      thermalCentiKelvin[index] = hot ? 31315 : 29315
    }
    rgba[out] = r; rgba[out + 1] = g; rgba[out + 2] = b; rgba[out + 3] = 255
  }
  return { width, height, rgba, thermalCentiKelvin }
}
/** Exact modeled three-point range instrument. Estimator registration must happen separately. */
export function renderInspectionRange(plan: InspectionPlan, body: RigidBodyState, nowMs: number, sequence: number, centerM: SensorVector = plan.config.asset.centerM): InspectionRangePacket {
  if (!Number.isFinite(nowMs) || nowMs < 0 || !Number.isSafeInteger(sequence) || sequence < 0) throw new RangeError('Invalid inspection range epoch')
  const asset = plan.config.asset
  // Validate producer pose and face bounds through the same camera geometry boundary.
  inspectionProjector(plan, body, centerM, false)
  const inverse = [body.quaternionWxyz[0], -body.quaternionWxyz[1], -body.quaternionWxyz[2], -body.quaternionWxyz[3]] as typeof body.quaternionWxyz
  const pointsBodyM = ([[-asset.widthM / 2, -asset.heightM / 2], [asset.widthM / 2, -asset.heightM / 2], [-asset.widthM / 2, asset.heightM / 2]] as [number, number][]).map(([u, v]) => inspectionRotate(inverse, [centerM[0] - body.positionM[0], centerM[1] + u - body.positionM[1], centerM[2] - v - body.positionM[2]])) as [SensorVector, SensorVector, SensorVector]
  return { version: 1, evidence: 'modeled-asset-range', assetId: asset.id, revision: asset.revision, sequence, capturedAtMs: nowMs, receivedAtMs: nowMs, rangeSigmaM: .005, clockUncertaintyMs: 1, pointsBodyM }
}
/** Recomputable pixel geometry, translational/rotational blur and declared pose qualification. */
export function inspectCaptureQuality(plan: InspectionPlan, capture: Omit<InspectionCapture, 'quality'>, motion: { velocityMps: number, angularRateRadS: number }): InspectionCaptureQuality {
  const { image } = capture, output = plan.config.calibration.output
  if (!Number.isInteger(output.width) || !Number.isInteger(output.height) || output.width < 16 || output.height < 16 || output.width * output.height > 65536 || !Number.isFinite(capture.exposureTimeUs) || capture.exposureTimeUs < 10 || capture.exposureTimeUs > 10000 || motion.velocityMps > 100 || motion.angularRateRadS > 100 || image.width !== output.width || image.height !== output.height || !(image.rgba instanceof Uint8Array) || image.rgba.length !== output.width * output.height * 4 || !(image.thermalCentiKelvin instanceof Uint16Array) || image.thermalCentiKelvin.length !== output.width * output.height || ![motion.velocityMps, motion.angularRateRadS, capture.positionSigmaM, capture.attitudeSigmaRad].every(n => Number.isFinite(n) && n >= 0)) throw new RangeError('Invalid inspection quality input')
  const station = plan.stations.find(s => s.id === capture.stationId)
  if (!station) throw new RangeError('Unknown inspection capture station')
  const camera = inspectionProjector(plan, capture.pose, capture.assetObservation.centerM), reasons: string[] = []
  const w = image.width, h = image.height
  const projected: (ReturnType<typeof camera.project> | undefined)[] = new Array(w * h)
  const projectedUnclipped: (ReturnType<typeof camera.project> | undefined)[] = new Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const index = y * w + x, temperature = image.thermalCentiKelvin[index]!
    if (image.rgba[index * 4 + 3] !== 255 || temperature !== 0 && (temperature < 15000 || temperature > 50000)) throw new RangeError('Invalid inspection image values')
    const hit = camera.project([x + .5, y + .5])
    projected[index] = hit
    if (hit) projectedUnclipped[index] = hit
  }
  const neighborPoint = (nx: number, ny: number) => {
    if (nx < w && ny < h) {
      const idx = ny * w + nx
      let cached = projectedUnclipped[idx]
      if (cached === undefined) {
        cached = camera.project([nx + .5, ny + .5], false)
        projectedUnclipped[idx] = cached
      }
      return cached
    }
    return camera.project([Math.min(nx + .5, w), Math.min(ny + .5, h)], false)
  }
  let gsdM = 0, minGsdM = Infinity, visible = 0, incidence = 0, mismatches = 0
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const index = y * w + x, temperature = image.thermalCentiKelvin[index]!
    const hit = projected[index]!
    if ((temperature !== 0) !== !!hit) mismatches++
    if (temperature === 0) continue
    visible++
    if (!hit) continue
    incidence = Math.max(incidence, hit.incidenceRad)
    const right = neighborPoint(x + 1, y)
    if (right) {
      const step = Math.min(x + 1.5, w) - (x + .5)
      const sampleGsd = Math.hypot(right.pointM[0] - hit.pointM[0], right.pointM[1] - hit.pointM[1], right.pointM[2] - hit.pointM[2]) / step
      gsdM = Math.max(gsdM, sampleGsd)
      if (sampleGsd > 0) minGsdM = Math.min(minGsdM, sampleGsd)
    }
    const down = neighborPoint(x, y + 1)
    if (down) {
      const step = Math.min(y + 1.5, h) - (y + .5)
      const sampleGsd = Math.hypot(down.pointM[0] - hit.pointM[0], down.pointM[1] - hit.pointM[1], down.pointM[2] - hit.pointM[2]) / step
      gsdM = Math.max(gsdM, sampleGsd)
      if (sampleGsd > 0) minGsdM = Math.min(minGsdM, sampleGsd)
    }
  }
  if (!visible || gsdM <= 0) reasons.push('asset not resolved')
  // Estimator pose is uncertain; modest silhouette displacement is expected. Large mismatch fails qualification.
  if (mismatches / (image.width * image.height) > .1) reasons.push('image geometry disagreement')
  // Finite zero metrics carry explicit rejection reasons when no face pixels intersect.
  const focalPx = Math.max(plan.config.calibration.intrinsics.fx * image.width / output.crop[2], plan.config.calibration.intrinsics.fy * image.height / output.crop[3])
  const blurGsdM = Number.isFinite(minGsdM) && minGsdM > 0 ? minGsdM : gsdM
  const blurPx = capture.exposureTimeUs / 1e6 * ((blurGsdM > 0 ? motion.velocityMps / blurGsdM : 0) + motion.angularRateRadS * focalPx)
  const expected = [capture.assetObservation.centerM[0] - plan.config.standOffM, capture.assetObservation.centerM[1] + station.uM, capture.assetObservation.centerM[2] - station.vM]
  const stationOffsetM = Math.hypot(...capture.pose.positionM.map((n, i) => n - expected[i]!))
  const assetFraction = visible / (image.width * image.height), q = plan.config.quality
  if (gsdM > q.maxGsdM) reasons.push('GSD exceeded')
  if (blurPx > q.maxBlurPx) reasons.push('motion blur exceeded')
  if (assetFraction < q.minAssetFraction) reasons.push('asset fraction insufficient')
  if (capture.positionSigmaM > q.maxPoseSigmaM) reasons.push('position uncertainty exceeded')
  if (capture.attitudeSigmaRad > q.maxAttitudeSigmaRad) reasons.push('attitude uncertainty exceeded')
  if (stationOffsetM > q.maxStationOffsetM) reasons.push('station offset exceeded')
  if (incidence > Math.PI / 3) reasons.push('view incidence exceeded')
  return { qualified: reasons.length === 0, reasons: [...new Set(reasons)], gsdM, blurPx, assetFraction, stationOffsetM, viewIncidenceRad: incidence, velocityMps: motion.velocityMps, angularRateRadS: motion.angularRateRadS }
}
