/**
 * Check a planned survey against an elevation grid of the actual site.
 *
 * The planner assumes one flat, possibly tilted, ground plane. This compares every leg of the route
 * with the real surface: the height left above it, and what uneven ground does to image detail and
 * overlap. Heights are taken relative to the grid's own value at the launch point, so the grid's
 * vertical datum does not have to match the aircraft's.
 *
 * A clear result covers the declared grid only. It cannot see wires, anything newer than the grid, or
 * anything thinner than a cell, and it approves no flight.
 */
import type { SensorVector } from '../sensors/types'
import type { SurfaceGeometry, SurfaceMetadata } from '../volumes/types'
import type { SurveyLane, SurveyPlan } from './types'
import { createCalibratedCamera } from '../camera/calibrated'
import { nedToGeodetic } from '../estimation/frames'
import { isPlainRecord } from '../shared/plain-data'
import { volumeLimits } from '../volumes/validation'
import { createUtmProjector, utmPoint } from './utm'

type Grid = Extract<SurfaceGeometry, { kind: 'cell-grid' }>
/** One mission, or a campaign with the first and last lane of each flight. */
export interface TerrainSurvey { plan: SurveyPlan, flights?: { firstLane: string, lastLane: string }[] }
export interface TerrainCheckRequest {
  version: 1
  /** `highest-object` includes trees and buildings. `bare-ground` has had them removed. */
  surface: 'highest-object' | 'bare-ground'
  /** Height to keep above everything in the grid, after the errors below. */
  clearanceM: number
  /** Aircraft half-width plus horizontal error of the aircraft and the grid. */
  horizontalM: number
  /** Combined height error of the aircraft and the grid. */
  verticalM: number
  /** Most that anything beside the launch point may rise above it. */
  launchReliefM: number
  /** Least overlap at the highest object in view, and the share of lane positions that must keep it. */
  minimumOverlap: { front: number, side: number, share: number }
}
export interface TerrainLeg {
  id: string
  /** Null when part of the leg crosses missing or uncovered cells. */
  clearanceM: number | null
  status: 'clear' | 'too-low' | 'unknown'
  /** Where the leg is lowest, or where it first loses the grid. */
  at: { eastM: number, northM: number, longitude: number, latitude: number }
}
export interface TerrainCheck {
  version: 1
  kind: 'survey-terrain-check'
  status: 'clear' | 'blocked' | 'unknown' | 'ground-only'
  reasons: string[]
  request: TerrainCheckRequest
  surface: { id: string, crs: string, evidence: SurfaceMetadata['provenance']['evidence'], sourceSha256: string, cellSizeM: number }
  launch: { elevationM: number | null, reliefM: number | null }
  requiredClearanceM: number
  minimumClearanceM: number | null
  legs: TerrainLeg[]
  imaging: { groundHeightM: [number, number], gsdM: number, frontOverlap: number, sideOverlap: number, shareWithinOverlap: number } | null
  /** Raise the survey by this much to clear every leg, and the image detail that would leave. */
  raise: { byM: number, gsdM: number, withinGsd: boolean } | null
  /** Ground slope through the launch point that best fits the grid under the lanes, leaving out objects that stand clear of it. */
  suggestedGradient: { gradient: [number, number], largestResidualM: number, share: number, usable: boolean } | null
  physicalFlightEnabled: false
  flightApproval: false
  limitations: string[]
}

function fail(reason: string): never { throw new TypeError(`Invalid terrain check: ${reason}`) }
export function validateTerrainRequest(input: unknown): TerrainCheckRequest {
  const keys = ['version', 'surface', 'clearanceM', 'horizontalM', 'verticalM', 'launchReliefM', 'minimumOverlap'] as const
  if (!isPlainRecord(input) || Object.getOwnPropertySymbols(input).length > 0 || Object.keys(input).length !== keys.length) fail('request fields')
  const values: Record<string, unknown> = {}
  for (const k of keys) {
    const desc = Object.getOwnPropertyDescriptor(input, k)
    if (!desc?.enumerable || !('value' in desc)) fail('request fields')
    values[k] = desc.value
  }
  if (values.version !== 1 || (values.surface !== 'highest-object' && values.surface !== 'bare-ground')) fail('request fields')
  const within = (n: unknown, min: number, max: number, name: string): number => {
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) fail(name)
    return n
  }
  const clearanceM = within(values.clearanceM, .5, 100, 'clearance')
  const horizontalM = within(values.horizontalM, .1, 50, 'horizontal margin')
  const verticalM = within(values.verticalM, 0, 50, 'vertical margin')
  const launchReliefM = within(values.launchReliefM, 0, 2, 'launch relief')
  const rawOverlap = values.minimumOverlap
  const overlapKeys = ['front', 'side', 'share'] as const
  if (!isPlainRecord(rawOverlap) || Object.getOwnPropertySymbols(rawOverlap).length > 0 || Object.keys(rawOverlap).length !== overlapKeys.length) fail('overlap')
  const overlapValues: Record<string, unknown> = {}
  for (const k of overlapKeys) {
    const desc = Object.getOwnPropertyDescriptor(rawOverlap, k)
    if (!desc?.enumerable || !('value' in desc)) fail('overlap')
    overlapValues[k] = desc.value
  }
  const front = within(overlapValues.front, .05, .9, 'front overlap')
  const side = within(overlapValues.side, .05, .9, 'side overlap')
  const share = within(overlapValues.share, .5, 1, 'overlap share')
  return {
    version: 1,
    surface: values.surface,
    clearanceM,
    horizontalM,
    verticalM,
    launchReliefM,
    minimumOverlap: { front, side, share },
  }
}

/** Flatten a row-major elevation grid once into a Float64Array (`null` -> `NaN`). */
function flattenGrid(grid: Grid): Float64Array {
  const out = new Float64Array(grid.width * grid.height)
  let offset = 0
  for (let r = 0; r < grid.height; r++) {
    const row = grid.rows[r]!
    for (let c = 0; c < grid.width; c++) {
      const z = row[c]
      out[offset++] = z === null || z === undefined ? Number.NaN : z
    }
  }
  return out
}

/** Highest (or lowest) value in the square of `radius` cells around each cell. Missing cells and edges give NaN. */
function windowed(exact: Float64Array, width: number, height: number, radius: number, highest: boolean, scratch: Float64Array): Float64Array {
  const size = 2 * radius + 1, sign = highest ? 1 : -1
  // Missing cells rank above everything, so one inside the window always surfaces.
  const values = new Float64Array(exact.length)
  for (let i = 0; i < exact.length; i++) {
    const z = exact[i]!
    values[i] = Number.isNaN(z) ? Infinity : sign * z
  }
  const queue = new Int32Array(Math.max(width, height))
  // Horizontal pass: values -> scratch
  scratch.fill(Infinity)
  for (let row = 0; row < height; row++) {
    const base = row * width
    let head = 0, tail = 0
    for (let i = 0; i < width; i++) {
      const value = values[base + i]!
      while (tail > head && values[base + queue[tail - 1]!]! <= value) tail--
      queue[tail++] = i
      if (queue[head]! <= i - size) head++
      if (i >= size - 1) scratch[base + i - radius] = values[base + queue[head]!]!
    }
  }
  // Vertical pass: scratch -> values
  values.fill(Infinity)
  for (let column = 0; column < width; column++) {
    let head = 0, tail = 0
    for (let i = 0; i < height; i++) {
      const value = scratch[i * width + column]!
      while (tail > head && scratch[queue[tail - 1]! * width + column]! <= value) tail--
      queue[tail++] = i
      if (queue[head]! <= i - size) head++
      if (i >= size - 1) values[(i - radius) * width + column] = scratch[queue[head]! * width + column]!
    }
  }
  for (let i = 0; i < values.length; i++) {
    const z = values[i]!
    values[i] = Number.isFinite(z) ? sign * z : Number.NaN
  }
  return values
}

function flightLegs({ plan, flights: campaign }: TerrainSurvey): { id: string, fromM: SensorVector, toM: SensorVector, lane: SurveyLane | null }[] {
  const { terrain, altitudeAglM } = plan.config, { lanes } = plan
  // A campaign climbs to survey height over home. A single mission climbs to its first lane's height.
  const flights = campaign
    ? (() => {
        if (!campaign.length) fail('campaign flights must cover every lane')
        let expectedStart = 0
        const mapped = campaign.map((f, i) => {
          const start = lanes.findIndex(l => l.id === f.firstLane)
          const end = lanes.findIndex(l => l.id === f.lastLane)
          if (start < 0 || end < start || start !== expectedStart) fail('campaign flight references unknown, out-of-order, or reversed lanes')
          expectedStart = end + 1
          return { name: `flight-${i + 1}-`, downM: terrain.downAtOriginM - altitudeAglM, lanes: lanes.slice(start, end + 1) }
        })
        if (expectedStart !== lanes.length) fail('campaign flights do not cover all lanes')
        return mapped
      })()
    : [{ name: '', downM: lanes[0]!.fromM[2], lanes }]
  return flights.flatMap((flight) => {
    const overHome: SensorVector = [0, 0, flight.downM]
    let previous = overHome
    const legs = flight.lanes.flatMap((lane) => {
      const pair = [{ id: `${flight.name}to-${lane.id}`, fromM: previous, toM: lane.fromM, lane: null }, { id: `${flight.name}${lane.id}`, fromM: lane.fromM, toM: lane.toM, lane }]
      previous = lane.toM
      return pair
    })
    return [...legs, { id: `${flight.name}return`, fromM: previous, toM: overHome, lane: null }]
  })
}

function fitGradient(points: [number, number, number][]): TerrainCheck['suggestedGradient'] {
  if (points.length < 3) return null
  // Bound regression sample set on ultra-fine DEMs to prevent multi-hundred-MiB allocations on Pi 5.
  const stride = points.length > 16384 ? Math.ceil(points.length / 16384) : 1
  const sample = stride === 1 ? points : points.filter((_, i) => i % stride === 0)
  let kept = sample, gradient: [number, number] = [0, 0]
  const residual = ([n, e, z]: [number, number, number]) => Math.abs(z - gradient[0] * n - gradient[1] * e)
  const solve = (subset: [number, number, number][]): [number, number] | null => {
    if (subset.length < 3) return null
    let nn = 0, ne = 0, ee = 0, nz = 0, ez = 0
    for (const [n, e, z] of subset) { nn += n * n; ne += n * e; ee += e * e; nz += n * z; ez += e * z }
    const determinant = nn * ee - ne * ne
    if (determinant <= 1e-6) return null
    return [(nz * ee - ez * ne) / determinant, (ez * nn - nz * ne) / determinant]
  }
  // Refit without the points that stand well clear of the rest, such as trees and buildings.
  for (let pass = 0; pass < 3; pass++) {
    const fitted = solve(kept)
    if (!fitted) return null
    gradient = fitted
    const typical = sample.map(residual).sort((a, b) => a - b)[Math.floor(sample.length / 2)]!
    kept = sample.filter(p => residual(p) <= Math.max(.05, 3 * typical))
  }
  const finalGradient = solve(kept)
  if (!finalGradient) return null
  gradient = finalGradient
  const share = kept.length / sample.length
  return { gradient, largestResidualM: kept.reduce((most, p) => Math.max(most, residual(p)), 0), share, usable: Math.hypot(...gradient) <= .1 && share >= 0.5 }
}

export function checkSurveyTerrain(survey: TerrainSurvey, surface: { metadata: SurfaceMetadata, geometry: Grid }, input: unknown): TerrainCheck {
  const request = validateTerrainRequest(input), { plan } = survey, { config } = plan, { geometry: grid, metadata } = surface, crs = metadata.reference.horizontalCrs
  if (!Array.isArray(plan.lanes) || plan.lanes.length === 0) fail('survey plan needs at least one lane')
  if (!grid || grid.kind !== 'cell-grid' || grid.rowOrder !== 'north-to-south' || grid.interpretation !== 'piecewise-constant-cell-elevation'
    || !Number.isSafeInteger(grid.width) || !Number.isSafeInteger(grid.height) || grid.width < 1 || grid.height < 1
    || grid.width * grid.height > volumeLimits.gridCells || !Number.isFinite(grid.cellSizeM) || grid.cellSizeM < 1e-5 || grid.cellSizeM > 1e6
    || !Number.isFinite(grid.westM) || !Number.isFinite(grid.southM) || !Array.isArray(grid.rows) || grid.rows.length !== grid.height) {
    fail('grid geometry')
  }
  for (const row of grid.rows) {
    if (!Array.isArray(row) || row.length !== grid.width) fail('grid row dimensions')
    for (const z of row) if (z !== null && (typeof z !== 'number' || !Number.isFinite(z))) fail('grid elevation value')
  }
  if (crs.kind !== 'wgs84-utm') fail('the grid needs a WGS84 UTM reference')
  if (metadata.reference.horizontalUnit !== 'metre' || metadata.reference.verticalUnit !== 'metre' || metadata.reference.elevationPositive !== 'up') fail('grid units')
  const cell = grid.cellSizeM, homeDownM = config.terrain.downAtOriginM
  if (cell > request.horizontalM * 4 + 2) fail('grid cells are too coarse for the horizontal margin')
  const index = (eastM: number, northM: number) => {
    const column = Math.floor((eastM - grid.westM) / cell), row = grid.height - 1 - Math.floor((northM - grid.southM) / cell)
    return column < 0 || row < 0 || column >= grid.width || row >= grid.height ? -1 : row * grid.width + column
  }
  const look = (values: Float64Array, eastM: number, northM: number) => { const i = index(eastM, northM); return i < 0 ? Number.NaN : values[i]! }
  // One more cell than the margin covers the distance between samples and the position within a cell.
  const overlapAt = (planned: number, heightM: number) => heightM <= lensM ? 0 : Math.max(0, 1 - (1 - planned) * plannedDepthM / (heightM - lensM))
  const cells = (radiusM: number) => Math.ceil(radiusM / cell) + 1
  const projectUtm = createUtmProjector(crs.id)
  const utmScratch = { eastM: 0, northM: 0 }
  const placeInto = (p: SensorVector, out: { eastM: number, northM: number, heightM: number }) => {
    const g = nedToGeodetic(p, config.origin)
    projectUtm(g.longitudeDeg, g.latitudeDeg, utmScratch)
    out.eastM = utmScratch.eastM
    out.northM = utmScratch.northM
    // Height above the launch surface, following the Earth rather than the local level plane.
    out.heightM = g.ellipsoidHeightM - config.origin.ellipsoidHeightM + homeDownM
  }
  const camera = createCalibratedCamera(config.calibration, config.heldOut), lensM = camera.originBodyM[2], plannedDepthM = config.altitudeAglM - lensM
  const exact = flattenGrid(grid)
  const scratch = new Float64Array(exact.length)
  const nearby = windowed(exact, grid.width, grid.height, cells(request.horizontalM), true, scratch)
  const imaged = cells(0.5 * Math.hypot(plan.footprintM.across, plan.footprintM.along) + Math.hypot(camera.originBodyM[0], camera.originBodyM[1]))
  const highest = windowed(exact, grid.width, grid.height, imaged, true, scratch)
  const lowest = windowed(exact, grid.width, grid.height, imaged, false, scratch)

  const home = { eastM: 0, northM: 0, heightM: 0 }
  placeInto([0, 0, homeDownM], home)
  const homeZ = look(exact, home.eastM, home.northM), besideHome = look(nearby, home.eastM, home.northM), reliefM = besideHome - homeZ
  const requiredClearanceM = request.clearanceM + request.verticalM, legs: TerrainLeg[] = []
  let lowGround = Infinity, highGround = -Infinity, imagingUnknown = false, anyLost = false, samples = 0, laneSamples = 0, overlapping = 0
  const maxUnderSamples = 16384
  let underStride = 1
  const under: [number, number, number][] = []
  const stepPos: SensorVector = [0, 0, 0]
  const here = { eastM: 0, northM: 0, heightM: 0 }
  for (const leg of flightLegs(survey)) {
    const d0 = leg.toM[0] - leg.fromM[0], d1 = leg.toM[1] - leg.fromM[1], d2 = leg.toM[2] - leg.fromM[2]
    const lengthM = Math.hypot(d0, d1, d2), steps = Math.max(1, Math.ceil(lengthM / (cell / 2)))
    if ((samples += steps) > 2000000) fail('grid is too fine for this route')
    const dropM = Math.abs(d2) / steps / 2
    let worst = Infinity, atEastM = home.eastM, atNorthM = home.northM, hasLost = false, lostEastM = 0, lostNorthM = 0
    for (let i = 0; i <= steps; i++) {
      const frac = i / steps
      stepPos[0] = leg.fromM[0] + d0 * frac
      stepPos[1] = leg.fromM[1] + d1 * frac
      stepPos[2] = leg.fromM[2] + d2 * frac
      placeInto(stepPos, here)
      const gapM = here.heightM - (look(nearby, here.eastM, here.northM) - homeZ) - dropM
      if (Number.isNaN(gapM)) {
        if (!hasLost) { hasLost = true; lostEastM = here.eastM; lostNorthM = here.northM }
      }
      else if (gapM < worst) { worst = gapM; atEastM = here.eastM; atNorthM = here.northM }
      if (!leg.lane) continue
      const top = here.heightM - (look(highest, here.eastM, here.northM) - homeZ), bottom = here.heightM - (look(lowest, here.eastM, here.northM) - homeZ)
      if (Number.isNaN(top) || Number.isNaN(bottom)) { imagingUnknown = true; continue }
      lowGround = Math.min(lowGround, top); highGround = Math.max(highGround, bottom)
      if (overlapAt(config.overlap.front, top) >= request.minimumOverlap.front && overlapAt(config.overlap.side, top) >= request.minimumOverlap.side) overlapping++
      const index = laneSamples++
      if (index % underStride === 0) {
        if (under.length >= maxUnderSamples) {
          underStride *= 2
          let write = 0
          for (let k = 0; k < under.length; k += 2) under[write++] = under[k]!
          under.length = write
        }
        under.push([stepPos[0], stepPos[1], homeZ - look(exact, here.eastM, here.northM)])
      }
    }
    if (hasLost) anyLost = true
    const tooLow = worst < requiredClearanceM
    const ptEastM = tooLow ? atEastM : hasLost ? lostEastM : atEastM
    const ptNorthM = tooLow ? atNorthM : hasLost ? lostNorthM : atNorthM
    const [longitude, latitude] = utmPoint(crs.id, ptEastM, ptNorthM)
    legs.push({
      id: leg.id,
      clearanceM: tooLow ? worst : hasLost ? null : worst,
      status: tooLow ? 'too-low' : hasLost ? 'unknown' : 'clear',
      at: { eastM: ptEastM, northM: ptNorthM, longitude, latitude },
    })
  }

  const known = !anyLost
  let minClearance = Infinity
  if (known) {
    for (const leg of legs) {
      if (leg.clearanceM !== null && leg.clearanceM < minClearance) minClearance = leg.clearanceM
    }
  }
  const minimumClearanceM = known && Number.isFinite(minClearance) ? minClearance : null
  // Scale the planner's own bound by depth. On a declared slope that bound already includes some relief.
  const gsdAt = (heightM: number) => heightM <= lensM ? Infinity : plan.gsdM * (heightM - lensM) / plannedDepthM
  const imaging = imagingUnknown || !laneSamples ? null : { groundHeightM: [lowGround, highGround] as [number, number], gsdM: gsdAt(highGround), frontOverlap: overlapAt(config.overlap.front, lowGround), sideOverlap: overlapAt(config.overlap.side, lowGround), shareWithinOverlap: overlapping / laneSamples }
  const byM = minimumClearanceM === null ? 0 : requiredClearanceM - minimumClearanceM, raisedGsdM = imaging ? gsdAt(imaging.groundHeightM[1] + byM) : null

  const reasons: string[] = []
  if (Number.isNaN(reliefM)) reasons.push('launch-unknown')
  else if (reliefM > request.launchReliefM) reasons.push('launch-obstructed')
  if (!known) reasons.push('route-outside-known-surface')
  if (legs.some(l => l.status === 'too-low')) reasons.push('clearance')
  if (!imaging) reasons.push('imaging-outside-known-surface')
  else {
    if (!Number.isFinite(imaging.gsdM) || imaging.gsdM > config.maxGsdM) reasons.push('gsd')
    if (imaging.shareWithinOverlap < request.minimumOverlap.share) reasons.push('overlap')
  }
  const blocked = reasons.some(r => ['launch-obstructed', 'clearance', 'gsd', 'overlap'].includes(r))
  return {
    version: 1, kind: 'survey-terrain-check', status: blocked ? 'blocked' : reasons.length ? 'unknown' : request.surface === 'bare-ground' ? 'ground-only' : 'clear', reasons, request,
    surface: { id: metadata.id, crs: crs.id, evidence: metadata.provenance.evidence, sourceSha256: metadata.provenance.sourceSha256, cellSizeM: cell },
    launch: { elevationM: Number.isNaN(homeZ) ? null : homeZ, reliefM: Number.isNaN(reliefM) ? null : reliefM },
    requiredClearanceM, minimumClearanceM, legs, imaging,
    raise: byM > 0 && raisedGsdM !== null ? { byM, gsdM: raisedGsdM, withinGsd: raisedGsdM <= config.maxGsdM } : null,
    suggestedGradient: imaging ? fitGradient(under) : null,
    physicalFlightEnabled: false, flightApproval: false,
    limitations: [
      'Wires, moving things, anything newer than the grid and anything thinner than a cell are not checked.',
      'The grid, its reference and the declared margins are the operator\'s. Their accuracy is not verified here.',
      ...(request.surface === 'bare-ground' ? ['Trees and buildings were removed from this grid, so the route is checked against the ground only.'] : []),
    ],
  }
}
