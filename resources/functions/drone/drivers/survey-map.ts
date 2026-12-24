import type { replaySurveyCamera } from './survey-replay'
import { createCalibratedCamera } from '../camera/calibrated'
import { nedToGeodetic } from '../estimation/frames'
import { nearestView } from '../mapping/nearest-view'
import { volumeBounds } from '../volumes/geometry'
import { syntheticFarmPlan } from './synthetic-survey'

interface Gap { parcel: string, south: number, west: number, north: number, east: number }

/** Fixed synthetic survey only. Adjacent missing runs of equal width merge within a parcel. */
export function mapSurveyReplay(images: ReturnType<typeof replaySurveyCamera>['images']) {
  const { config, survey } = syntheticFarmPlan()
  const { calibration, heldOut, origin, boundary, terrain, holes } = config.survey
  const camera = createCalibratedCamera(calibration, heldOut)
  const [south, west, north, east] = volumeBounds(boundary)
  const pitchM = 0.25, width = (east - west) / pitchM, height = (north - south) / pitchM
  if (width !== 96 || height !== 160 || holes.length || terrain.downAtOriginM !== 0 || terrain.gradient.some(n => n !== 0))
    throw new Error('Unexpected replay geometry')
  const seen = new Set<number>()
  const output = calibration.output
  for (const image of images) {
    if (seen.has(image.sequence) || image.rgba.length !== output.width * output.height * 4)
      throw new Error('Invalid replay image')
    seen.add(image.sequence)
  }
  const headings = new Map(survey.lanes.map(lane => [lane.id, lane.headingDeg]))
  const ns = images.filter(image => headings.get(image.reference) === 0)
  const ew = images.filter(image => headings.get(image.reference) === 90)
  if (ns.length + ew.length !== images.length) throw new Error('Unknown replay lane')
  const rgba = new Uint8Array(width * height * 4)
  const rows = ['row,column,views,sequence,pixelX,pixelY']
  const parcels = config.parcels.map((parcel) => {
    if (!('boundsM' in parcel)) throw new Error('The fixed synthetic survey uses rectangular parcels')
    return { id: parcel.id, boundsM: parcel.boundsM, coveredM2: 0, multipleViewsM2: 0, bothAxesM2: 0, missingM2: 0 }
  })
  const gaps: Gap[] = []
  const adjacent = new Map<string, Gap>()
  for (let row = 0; row < height; row++) {
    const top = north - row * pitchM, n = top - pitchM / 2
    let run: Gap | null = null
    for (let column = 0; column < width; column++) {
      const left = west + column * pitchM, e = left + pitchM / 2
      const matching = parcels.filter(parcel => {
        const [s, w, t, r] = parcel.boundsM
        return top - pitchM >= s && left >= w && top <= t && left + pitchM <= r
      })
      if (matching.length !== 1) throw new Error('Ambiguous replay parcel')
      const parcel = matching[0]!
      const vertical = nearestView(camera, ns, [n, e, 0], output.width, output.height)
      const horizontal = nearestView(camera, ew, [n, e, 0], output.width, output.height)
      const count = vertical.count + horizontal.count
      if (vertical.count && horizontal.count) parcel.bothAxesM2 += pitchM ** 2
      const selected = !vertical.selected || (horizontal.selected && horizontal.selected.distanceM < vertical.selected.distanceM)
        ? horizontal.selected : vertical.selected
      if (selected) {
        const { view, pixel: [x, y] } = selected
        const offset = (y * output.width + x) * 4
        if (view.rgba[offset + 3] !== 255) throw new Error('Invalid modeled pixel')
        rgba.set(view.rgba.subarray(offset, offset + 4), (row * width + column) * 4)
        rows.push([row, column, count, view.sequence, x, y].join(','))
        parcel.coveredM2 += pitchM ** 2
        if (count > 1) parcel.multipleViewsM2 += pitchM ** 2
      }
      else {
        rows.push([row, column, 0, '', '', ''].join(','))
        parcel.missingM2 += pitchM ** 2
        if (run && run.parcel !== parcel.id) {
          const key = [run.parcel, run.west, run.east].join(',')
          const above = adjacent.get(key)
          if (above && above.south === run.north) above.south = run.south
          else { adjacent.set(key, run); gaps.push(run) }
          run = null
        }
        run ??= { parcel: parcel.id, north: top, south: top - pitchM, west: left, east: left }
        run.east += pitchM
      }
      if (run && (selected || column === width - 1)) {
        const key = [run.parcel, run.west, run.east].join(',')
        const above = adjacent.get(key)
        if (above && above.south === run.north) above.south = run.south
        else { adjacent.set(key, run); gaps.push(run) }
        run = null
      }
    }
  }
  function point(n: number, e: number) {
    const p = nedToGeodetic([n, e, 0], origin)
    return [p.longitudeDeg, p.latitudeDeg]
  }
  const features = gaps.map(gap => {
    const { parcel, south, west, north, east } = gap
    const areaM2 = (north - south) * (east - west)
    const ring = [point(south, west), point(south, east), point(north, east), point(north, west), point(south, west)]
    return {
      type: 'Feature', properties: { parcel, source: 'synthetic-camera-replay', reason: 'unobserved', areaM2 },
      geometry: { type: 'Polygon', coordinates: [ring] },
    }
  })
  const world = [pitchM, 0, 0, -pitchM, west + pitchM / 2, north - pitchM / 2].join('\n') + '\n'
  return { rgba, world, sources: rows.join('\n') + '\n', gaps: { type: 'FeatureCollection', features },
    summary: { width, height, pitchM, west, north, coordinates: 'local-east-north-metres', method: 'nearest-view-cell-centres', parcels } }
}
