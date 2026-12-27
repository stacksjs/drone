import type { SurveyTiming } from './stations'
import { partitionStillVisit, partitionSurvey, surveyFlightSeconds, SurveyDirectionError, surveyStorage } from './sorties'
import type { DistanceModel } from '../missions/plan'
import { missionDistance } from '../missions/plan'
import type { SensorVector } from '../sensors/types'
import type { SurveyConfig, SurveyLane, SurveyPlan, SurveyPoint } from './types'
import { createCalibratedCamera } from '../camera/calibrated'
import { geodeticToEcef } from '../estimation/frames'
import { expectPlainRecord } from '../shared/plain-data'
import { volumeCross2D, volumeGeometryEpsilon, volumeOnSegment, volumeSegmentsTouch, volumeSignedArea } from '../volumes/geometry'

// Untagged v1 plans budgeted diagonal transfers. Preserve both historical
// arithmetic profiles only when rechecking the complete archived plan.
export type SurveyModel = DistanceModel | 'legacy-scaled'
export function routeModels(plan: SurveyPlan): readonly SurveyModel[] {
  if (!plan || typeof plan !== 'object') return []
  return Object.hasOwn(plan, 'routeModel') ? ['scaled'] : ['legacy-scaled', 'direct']
}
export function routeDistance(model: SurveyModel): DistanceModel {
  if (model === 'legacy-scaled' || model === 'scaled') return 'scaled'
  if (model === 'direct') return model
  throw new TypeError('Unknown survey model')
}

function fail(reason: string): never { throw new RangeError(`Invalid survey: ${reason}`) }
function record(value: unknown, fields: string[], label: string): Record<string, unknown> {
  return expectPlainRecord(value, fields, () => fail(`${label} fields`))
}
function bounded(value: unknown, min: number, max: number, label: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) fail(label)
}
const cross = (a: SurveyPoint, b: SurveyPoint, c: SurveyPoint): number => volumeCross2D(a, b, c)
const on = (a: SurveyPoint, b: SurveyPoint, p: SurveyPoint): boolean => volumeOnSegment(p, a, b)
const intersects = (a: SurveyPoint, b: SurveyPoint, c: SurveyPoint, d: SurveyPoint): boolean => volumeSegmentsTouch(a, b, c, d)
const area = (ring: SurveyPoint[]): number => Math.abs(volumeSignedArea(ring))
function inside(point: SurveyPoint, ring: SurveyPoint[]): boolean {
  let result = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!
    if (on(a, b, point)) return false
    if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) result = !result
  }
  return result
}
function validateRing(value: unknown): SurveyPoint[] {
  if (!Array.isArray(value) || value.length < 3 || value.length > 64) fail('polygon vertex budget')
  const ring: SurveyPoint[] = []
  for (const p of value) {
    if (!Array.isArray(p) || p.length !== 2) fail('polygon coordinate')
    const x = p[0], y = p[1]
    bounded(x, -500, 500, 'polygon coordinate')
    bounded(y, -500, 500, 'polygon coordinate')
    ring.push([x, y])
  }
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!, b = ring[(i + 1) % ring.length]!
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-5) fail('duplicate polygon vertex')
    for (let j = i + 1; j < ring.length; j++) {
      if (j === i + 1 || (i === 0 && j === ring.length - 1)) continue
      if (intersects(a, b, ring[j]!, ring[(j + 1) % ring.length]!)) fail('self-intersecting polygon')
    }
    const c = ring[(i + 2) % ring.length]!
    const edgeScale = Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - b[0], c[1] - b[1]))
    if (Math.abs(cross(a, b, c)) < volumeGeometryEpsilon * edgeScale) fail('collinear polygon vertices')
  }
  if (area(ring) < .0001) fail('polygon area')
  return ring
}
function ringsTouch(a: SurveyPoint[], b: SurveyPoint[]): boolean {
  return a.some((p, i) => b.some((q, j) => intersects(p, a[(i + 1) % a.length]!, q, b[(j + 1) % b.length]!)))
}

/** Strict, bounded transect planning. AOI exclusions are imaging masks, not no-fly regions. */
export function createSurveyPlan(input: unknown, model: SurveyModel = 'scaled'): SurveyPlan {
  const plan = surveyGeometry(input, routeDistance(model), 'recording', undefined, model === 'scaled')
  const { requiredWh, config: c } = plan
  if (requiredWh > c.power.availableWh * (1 - c.power.reservePercent / 100)) fail('endurance reserve exceeded')
  return plan
}

/** A campaign must check each separate launch and recovery against the declared pack. */
export function createSurveyCampaign(input: unknown, series?: unknown, timing?: SurveyTiming) {
  return partitionSurvey(surveyGeometry(input, 'scaled', timing ? 'recording' : 'campaign', series), series, timing)
}

/** The complete campaign route with its footprint and image detail, and the flights that divide it. */
export function createSurveyFlights(input: unknown): { plan: SurveyPlan, flights: { firstLane: string, lastLane: string }[] } {
  const plan = surveyGeometry(input, 'scaled', 'campaign')
  return { plan, flights: partitionSurvey(plan).flights.map(({ firstLane, lastLane }) => ({ firstLane, lastLane })) }
}

export function createStillVisitCampaign(input: unknown) {
  return partitionStillVisit(surveyGeometry(input, 'scaled', 'campaign'))
}

// Recompute the complete raw campaign at every admission and replay. A
// caller cannot supply a lane slice, a pack estimate or a blocker override.
export function createSurveySortie(input: unknown, number: number): SurveyPlan {
  if (!Number.isSafeInteger(number) || number < 1 || number > 128) fail('invalid sortie number')
  const plan = surveyGeometry(input, 'scaled', 'campaign')
  const campaign = partitionSurvey(plan)
  const flight = campaign.flights[number - 1]
  if (!flight) fail('sortie outside planned campaign')
  const { firstLane, lastLane, distanceM, estimatedPhotos, estimatedSeconds, requiredWh, ownedSimulator } = flight
  if (ownedSimulator.blockers.length) fail('sortie simulator blockers: ' + ownedSimulator.blockers.join(', '))
  const start = plan.lanes.findIndex(lane => lane.id === firstLane)
  const end = plan.lanes.findIndex(lane => lane.id === lastLane)
  return {
    ...plan, routeModel: 'campaign', sortie: { number, total: campaign.flights.length, firstLane, lastLane },
    lanes: plan.lanes.slice(start, end + 1), distanceM, estimatedPhotos, estimatedSeconds, requiredWh,
    assumptions: [...plan.assumptions, 'One flight with a fresh pack. Coverage uses the full field and excludes images from other flights.'],
  }
}

// Single-mission v1 recordings and retained timing compare every lane endpoint exactly.
// Keep their original projection separate from planning new multi-flight campaigns.
function recordedDirection(degrees: number): SurveyPoint {
  const angle = degrees * Math.PI / 180
  return [Math.cos(angle), Math.sin(angle)]
}

/** Fixed arithmetic for campaign clipping. Native trig can change a reserve decision by one ulp. */
export function campaignDirection(degrees: number): SurveyPoint {
  // Includes the optional second sweep at heading + 90 degrees.
  bounded(degrees, -180, 270, 'campaign direction')
  const quadrant = Math.round(degrees / 90)
  const residual = degrees - quadrant * 90
  const angle = Math.abs(residual) * (Math.PI / 180)
  // Evaluate on [0, pi/4]. Through degrees 18 and 19 both next terms are below 4e-21.
  const square = angle * angle
  let cosine = 1, sine = 1
  for (let i = 18; i >= 2; i -= 2) {
    cosine = 1 - square * cosine / (i * (i - 1))
    sine = 1 - square * sine / (i * (i + 1))
  }
  sine *= angle
  if (Math.abs(residual) === 30) { cosine = Math.sqrt(3) / 2; sine = .5 }
  if (Math.abs(residual) === 45) cosine = sine = Math.SQRT1_2
  if (residual < 0) sine = -sine
  switch ((quadrant + 4) % 4) {
    case 1: return [-sine, cosine]
    case 2: return [-cosine, -sine]
    case 3: return [sine, -cosine]
    default: return [cosine, sine]
  }
}

function surveyGeometry(input: unknown, model: DistanceModel, projection: 'recording' | 'campaign', series?: unknown, vertical = false): SurveyPlan {
  const arithmetic = input && typeof input === 'object' && Object.hasOwn(input, 'simulationMath')
  const deadline = input && typeof input === 'object' && Object.hasOwn(input, 'deadlineModel')
  const split = input && typeof input === 'object' && Object.hasOwn(input, 'simulatorSplit')
  const raw = record(input, ['version', 'id', 'origin', 'boundary', 'holes', 'altitudeAglM', 'maxGsdM', 'overlap', 'headingDeg', 'crosshatch', 'terrain', 'speedMps', 'minTriggerIntervalMs', 'exposureTimeUs', 'power', 'calibration', 'heldOut', ...(split ? ['simulatorSplit'] : []), ...(deadline ? ['deadlineModel'] : []), ...(arithmetic ? ['simulationMath'] : [])], 'config')
  if (arithmetic && (raw.simulationMath !== 'scaled-tilt-v1' || projection !== 'campaign' || series !== undefined))
    fail('simulationMath requires scaled-tilt-v1 and a raw campaign')
  if (deadline && (raw.deadlineModel !== 'ground-settle' || projection !== 'campaign' || series !== undefined))
    fail('deadlineModel requires ground-settle and a raw campaign')
  if (split && (raw.simulatorSplit !== true || projection !== 'campaign' || series !== undefined))
    fail('simulatorSplit requires true and a raw campaign without recorded timing')
  const origin = record(raw.origin, ['latitudeDeg', 'longitudeDeg', 'ellipsoidHeightM'], 'origin') as unknown as SurveyConfig['origin']
  geodeticToEcef(origin)
  const boundary = validateRing(raw.boundary)
  if (!Array.isArray(raw.holes) || raw.holes.length > 8) fail('hole budget')
  const holes: SurveyPoint[][] = []
  for (let i = 0; i < raw.holes.length; i++) {
    const hole = validateRing(raw.holes[i])
    if (ringsTouch(boundary, hole) || !hole.every(p => inside(p, boundary))) fail('hole outside or touching boundary')
    for (let j = 0; j < i; j++) if (ringsTouch(hole, holes[j]!) || inside(hole[0]!, holes[j]!) || inside(holes[j]![0]!, hole)) fail('overlapping or nested holes')
    holes.push(hole)
  }
  if (boundary.length + holes.reduce((sum, h) => sum + h.length, 0) > 128) fail('total vertex budget')
  const overlap = record(raw.overlap, ['front', 'side'], 'overlap') as unknown as SurveyConfig['overlap']
  bounded(overlap.front, .1, .9, 'front overlap'); bounded(overlap.side, .1, .9, 'side overlap')
  const terrain = record(raw.terrain, ['downAtOriginM', 'gradient'], 'terrain') as unknown as SurveyConfig['terrain']
  bounded(terrain.downAtOriginM, -100, 100, 'terrain origin')
  if (!Array.isArray(terrain.gradient) || terrain.gradient.length !== 2) fail('terrain gradient')
  const gradient: SurveyPoint = [terrain.gradient[0]!, terrain.gradient[1]!]
  for (const n of gradient) bounded(n, -.1, .1, 'terrain gradient')
  const slope = Math.hypot(...gradient); if (slope > .1) fail('terrain slope')
  const power = record(raw.power, ['availableWh', 'hoverW', 'reservePercent'], 'power') as unknown as SurveyConfig['power']
  bounded(power.availableWh, .1, 10000, 'available power'); bounded(power.hoverW, 100, 2000, 'hover power'); bounded(power.reservePercent, 25, 80, 'reserve')
  const c: SurveyConfig = {
    ...(raw as unknown as SurveyConfig),
    origin: { latitudeDeg: origin.latitudeDeg, longitudeDeg: origin.longitudeDeg, ellipsoidHeightM: origin.ellipsoidHeightM },
    boundary,
    holes,
    overlap: { front: overlap.front, side: overlap.side },
    terrain: { downAtOriginM: terrain.downAtOriginM, gradient },
    power: { availableWh: power.availableWh, hoverW: power.hoverW, reservePercent: power.reservePercent },
  }
  if (c.version !== 1 || typeof c.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(c.id)) fail('version or identifier')
  bounded(c.altitudeAglM, .5, 100, 'altitude'); bounded(c.maxGsdM, .001, 10, 'maximum GSD')
  bounded(c.headingDeg, -180, 180, 'heading'); if (typeof c.crosshatch !== 'boolean') fail('crosshatch')
  bounded(c.speedMps, .05, .6, 'speed'); bounded(c.minTriggerIntervalMs, 20, 10000, 'trigger interval'); bounded(c.exposureTimeUs, 10, 100000, 'exposure')
  if (!Number.isInteger(c.minTriggerIntervalMs) || !Number.isInteger(c.exposureTimeUs) || c.exposureTimeUs / 1000 >= c.minTriggerIntervalMs) fail('capture timing')
  const camera = createCalibratedCamera(c.calibration, c.heldOut), calibration = camera.calibration
  const offset = Math.hypot(camera.originBodyM[0], camera.originBodyM[1])
  if (calibration.evidence !== 'synthetic' && calibration.evidence !== 'declared-bench') fail('calibration evidence')
  const down = camera.bodyRay([calibration.output.width / 2, calibration.output.height / 2])
  // The inscribed disc is invariant under mounting yaw. Reject tilt even if a crop conceals it.
  const q = calibration.extrinsics.quaternionWxyz
  if (q[1] !== 0 || q[2] !== 0 || Math.abs(Math.hypot(q[0], q[3]) - 1) > 1e-12 || Math.hypot(down[0], down[1]) > 1e-8) fail('centered nadir camera required')
  const depth = c.altitudeAglM - camera.originBodyM[2]
  const [k1, k2, p1, p2, k3] = calibration.intrinsics.distortion
  const derivativeDelta = 12 * Math.abs(k1) + 80 * Math.abs(k2) + 448 * Math.abs(k3) + 16 * (Math.abs(p1) + Math.abs(p2))
  const i = calibration.intrinsics, crop = calibration.output.crop
  const opticalRadius = Math.min((i.cx - crop[0]) / i.fx, (crop[0] + crop[2] - i.cx) / i.fx, (i.cy - crop[1]) / i.fy, (crop[1] + crop[3] - i.cy) / i.fy) / (1 + derivativeDelta)
  if (opticalRadius <= 0 || opticalRadius > 2) fail('uncertified nadir field of view')
  const cornerRays = ([[0, 0], [calibration.output.width, 0], [0, calibration.output.height], [calibration.output.width, calibration.output.height]] as SurveyPoint[]).map(pixel => camera.bodyRay(pixel))
  const radius = Math.max(...cornerRays.map(ray => Math.hypot(ray[0], ray[1])))
  // Terrain under the lens can differ from terrain under the body in either direction.
  const minimumDepth = (depth - slope * offset) / (1 + slope * radius)
  const maximumDepth = (depth + slope * offset) / (1 - slope * radius)
  if (1 - slope * radius <= .1 || minimumDepth < camera.report.minDepthM || maximumDepth > camera.report.maxDepthM) fail('terrain outside calibrated depth coverage')
  // For ground radius r about the body, require r + offset <= (depth - slope*r) * opticalRadius.
  if (depth * opticalRadius <= offset) fail('camera offset leaves no guaranteed footprint')
  const width = (Math.SQRT2 * depth * opticalRadius - Math.SQRT2 * offset) / (1 + slope * opticalRadius)
  // An inscribed square fits every transect heading. The distortion derivative bound holds over the full certified lens disc.
  const gsdM = maximumDepth * Math.max(crop[2] / calibration.output.width / i.fx, crop[3] / calibration.output.height / i.fy) / (1 - derivativeDelta) * (1 + radius * slope) / (1 - radius * slope)
  if (gsdM > c.maxGsdM) fail('maximum GSD exceeded')
  const captureSpacingM = width * (1 - c.overlap.front), laneSpacing = width * (1 - c.overlap.side)
  const triggerIntervalMs = Math.floor(captureSpacingM / c.speedMps * 1000)
  if (triggerIntervalMs < c.minTriggerIntervalMs) fail('camera trigger capacity exceeded')
  // A lane cap can stop clipping before partitioning. Still reject an incompatible disk profile.
  surveyStorage({ config: c, captureSpacingM }, series)
  const lanes: SurveyLane[] = []
  for (const headingDeg of c.crosshatch ? [c.headingDeg, c.headingDeg + 90] : [c.headingDeg]) {
    const along = projection === 'campaign' ? campaignDirection(headingDeg) : recordedDirection(headingDeg)
    const across: SurveyPoint = [-along[1], along[0]]
    const rings = [c.boundary, ...c.holes].map(ring => ring.map(p => [p[0] * along[0] + p[1] * along[1], p[0] * across[0] + p[1] * across[1]] as SurveyPoint))
    const low = Math.min(...rings[0]!.map(p => p[1])), high = Math.max(...rings[0]!.map(p => p[1]))
    const count = Math.ceil((high - low) / laneSpacing)
    if (!Number.isFinite(count) || count > 128) throw new SurveyDirectionError('Invalid survey: lane resource budget')
    for (let row = 0; row < count; row++) {
      const y = low + (row + .5) * (high - low) / count
      const events: { x: number, outer: boolean }[] = []
      for (let r = 0; r < rings.length; r++) for (let v = 0; v < rings[r]!.length; v++) {
        const a = rings[r]![v]!, b = rings[r]![(v + 1) % rings[r]!.length]!
        if ((a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y)) events.push({ x: a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]), outer: r === 0 })
      }
      events.sort((a, b) => a.x - b.x)
      let inOuter = false, inHole = false
      const segments: [number, number][] = []
      for (let e = 0; e < events.length - 1; e++) {
        if (events[e]!.outer) inOuter = !inOuter; else inHole = !inHole
        if (inOuter && !inHole && events[e + 1]!.x - events[e]!.x > 1e-6) segments.push([events[e]!.x, events[e + 1]!.x])
      }
      if (row % 2) segments.reverse()
      for (const segment of segments) {
        const [start, end] = row % 2 ? [segment[1], segment[0]] : segment
        const point = (x: number): SensorVector => { const n = x * along[0] + y * across[0], e = x * along[1] + y * across[1]; return [n, e, c.terrain.downAtOriginM + c.terrain.gradient[0] * n + c.terrain.gradient[1] * e - c.altitudeAglM] }
        const fromM = point(start!), toM = point(end!)
        lanes.push({ id: `lane-${lanes.length + 1}`, fromM, toM, lengthM: missionDistance(toM.map((n, d) => n - fromM[d]!), model), headingDeg })
        if (lanes.length > 128) throw new SurveyDirectionError('Invalid survey: lane resource budget')
      }
    }
  }
  if (!lanes.length) throw new SurveyDirectionError('Invalid survey: empty clipped survey')
  // The owned mission takes off and returns at the first lane's down
  // coordinate, including on slopes. The rally point is above home.
  const rallyDown = vertical ? lanes[0]!.fromM[2] : 0
  const rally: SensorVector = [0, 0, rallyDown]
  let distanceM = Math.abs(rallyDown), previous = rally
  for (const lane of lanes) { distanceM += missionDistance(lane.fromM.map((n, d) => n - previous[d]!), model) + lane.lengthM; previous = lane.toM }
  distanceM += missionDistance([previous[0], previous[1], previous[2] - rallyDown], model)
  distanceM += Math.abs(rallyDown)
  const estimatedSeconds = surveyFlightSeconds(distanceM / c.speedMps, lanes.length, vertical ? c.minTriggerIntervalMs : 0, c.deadlineModel)
  const requiredWh = estimatedSeconds * c.power.hoverW / 3600
  return { version: 1, ...(vertical && { routeModel: 'vertical' as const }), config: structuredClone(c), areaM2: area(c.boundary) - c.holes.reduce((sum, h) => sum + area(h), 0), lanes, footprintM: { along: width, across: width }, gsdM, captureSpacingM, triggerIntervalMs, estimatedPhotos: lanes.reduce((sum, lane) => sum + Math.ceil(lane.lengthM / captureSpacingM) + 1, 0), distanceM, estimatedSeconds, requiredWh, assumptions: ['Collection only; no reconstruction or measured survey accuracy.', 'Nadir planned pose with initial simulation north; absolute heading is not observed.', 'Conservative central footprint square, certified lens derivative and declared terrain plane.', 'AOI holes exclude imaging transects; connectors may cross holes and footprints may extend outside the AOI.', 'Endurance estimate includes launch, return, transit and settling; wind and physical battery performance are unverified.'] }
}
