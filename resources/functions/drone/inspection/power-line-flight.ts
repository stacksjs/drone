/**
 * Fly a planned power-line pass through the owned vehicle runtime and photograph the line.
 *
 * The route comes from `planPowerLineInspection`. It runs on the shared sensor, estimator, mission,
 * authority and multirotor path, with the authority fence drawn around this route. A camera held
 * level by a modeled mount photographs the outermost conductor at every station. Conductors swing
 * with the wind that also pushes the aircraft. Clearance is measured from the modeled aircraft to
 * the swung conductors, separately from everything the flight itself decides on.
 *
 * Positions, wind, conductors and temperatures are declared. Nothing here inspects a real line.
 */
import type { PhysicsSensorErrors } from '../controls/sensors'
import type { SensorVector } from '../sensors/types'
import type { VehicleControllerContext, VehicleMissionPlan, VehiclePlant, VehicleMissionTask, VehiclePayloadAck, VehiclePayloadCommand, VehiclePlantState } from '../vehicles/types'
import type { PowerLineInspectionConfig, PowerLinePlan } from './power-line'
import { multirotorModel } from '../controls/model'
import { createRigidBody } from '../controls/physics'
import { createMultirotorPlant, createMultirotorProfile, createMultirotorSession } from '../vehicles/multirotor/profile'
import { runVehicleSimulation } from '../vehicles/runtime'
import { expectPlainRecord, expectPlainRecordAsGiven, validatePlainData } from '../shared/plain-data'
import { conductorBlowoutRad, createPowerLineGeometry, planPowerLineInspection } from './power-line'

export const powerLineRaster = Object.freeze({ width: 256, height: 192 })
export const powerLineScenarios = ['nominal', 'wind-toward-line', 'wind-from-line', 'navigation-degraded', 'pause-resume', 'camera-loss', 'position-loss', 'rc-override'] as const
export type PowerLineScenario = typeof powerLineScenarios[number]
/** A declared warm length of one conductor, such as a joint. It is image content, not a detected defect. */
export interface PowerLineJoint { id: string, conductorId: string, alongM: number, halfLengthM: number, centiKelvin: number }
export interface PowerLineFlightConfig {
  version: 1
  line: PowerLineInspectionConfig
  joints: PowerLineJoint[]
  exposureTimeUs: number
  power: { availableWh: number, reservePercent: number }
}
export interface PowerLineCapture {
  id: string
  stationId: string
  capturedAtMs: number
  acknowledgedAtMs: number
  /** Estimated camera pose at capture. The mount holds pitch and roll level, so only yaw comes from the aircraft. */
  positionM: SensorVector
  yawRad: number
  pitchRad: number
  velocityMps: number
  width: number
  height: number
  rgba: Uint8Array
  thermalCentiKelvin: Uint16Array
  quality: { qualified: boolean, reasons: string[], gsdM: number, blurPx: number, stationOffsetM: number, spanFraction: number }
}
export interface PowerLineFlight {
  version: 1
  evidence: 'owned-power-line-physics-simulation'
  physicalFlightEnabled: false
  physicalInspectionVerified: false
  visitId: string
  scenario: PowerLineScenario
  config: PowerLineFlightConfig
  plan: PowerLinePlan
  mission: VehicleMissionPlan
  status: 'completed' | 'diverted' | 'blocked' | 'incomplete'
  reason: string
  captures: PowerLineCapture[]
  /** Planned stations without a confirmed photo. They stay listed; nothing retries them. */
  missingStations: string[]
  /** Least distance from the modeled aircraft's surface to a swung conductor while airborne. */
  minimumConductorM: number | null
  minimumTowerM: number | null
  approachDistanceKept: boolean
  /** The modeled board ended with every motor at zero and no live command. */
  boardNeutral: boolean
  /** Largest distance from the modeled aircraft to the planned route or its landing diversion, including any fall after the motors stop. */
  maximumRouteErrorM: number
  /** False when wind pushed the aircraft further off its route than the clearance budget allows for. */
  positionBoundKept: boolean
  path: { atMs: number, positionM: SensorVector, taskId: string, conductorM: number }[]
}

export function failPowerLineFlight(reason: string): never { throw new RangeError(`Invalid power-line flight: ${reason}`) }
export const lineDistance = (a: SensorVector, b: SensorVector) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
function segmentDistance(p: SensorVector, a: SensorVector, b: SensorVector) {
  const d = b.map((n, i) => n - a[i]!) as SensorVector, squared = d[0] ** 2 + d[1] ** 2 + d[2] ** 2
  const t = squared === 0 ? 0 : Math.max(0, Math.min(1, d.reduce((sum, n, i) => sum + n * (p[i]! - a[i]!), 0) / squared))
  return lineDistance(p, a.map((n, i) => n + d[i]! * t) as SensorVector)
}
const ambientCentiKelvin = 29315
/** Usable errors: the same class of receiver the cargo flights hold position with. */
const degradedNavigation: PhysicsSensorErrors = { seed: 1, gnssPositionNoiseM: .05, gnssVelocityNoiseMps: .02, gyroBiasRadS: [.01, -.01, .005], accelBiasMps2: [.1, -.1, .05], gyroNoiseRadS: .01, accelNoiseMps2: .1, jitterMs: 10 }

export function validatePowerLineFlightConfig(input: unknown): { config: PowerLineFlightConfig, plan: PowerLinePlan } {
  validatePlainData(input, { maxNodes: 2048, maxDepth: 8, maxWireBytes: 262144, onError: () => failPowerLineFlight('config') })
  const raw = expectPlainRecord(input, ['version', 'line', 'joints', 'exposureTimeUs', 'power'], () => failPowerLineFlight('config'))
  if (raw.version !== 1) failPowerLineFlight('version')
  const plan = planPowerLineInspection(raw.line), line = plan.config
  if (!plan.feasible) failPowerLineFlight(`route is not clear (${plan.reasons.join(', ')})`)
  if (line.launchM.some(n => n !== 0)) failPowerLineFlight('launch must be the local origin')
  if (plan.stations.length > 8) failPowerLineFlight('more than 8 stations')
  if (plan.stations.some(station => station.positionM[2] > -2) || plan.routeM[1]![2] > -2) failPowerLineFlight('route is below 2 m')
  if (line.speedMps > 3) failPowerLineFlight('speed above 3 m/s')
  const exposureTimeUs = raw.exposureTimeUs
  if (!(typeof exposureTimeUs === 'number' && Number.isInteger(exposureTimeUs) && exposureTimeUs >= 10 && exposureTimeUs <= 10000)) failPowerLineFlight('exposure')
  const rawPower = expectPlainRecordAsGiven(raw.power, ['availableWh', 'reservePercent'], () => failPowerLineFlight('power'))
  const availableWh = rawPower.availableWh, reservePercent = rawPower.reservePercent
  if (!(typeof availableWh === 'number' && Number.isFinite(availableWh) && availableWh >= 1 && availableWh <= 1000) || !(typeof reservePercent === 'number' && Number.isFinite(reservePercent) && reservePercent >= 26 && reservePercent <= 80)) failPowerLineFlight('power')
  if (!Array.isArray(raw.joints) || raw.joints.length > 16) failPowerLineFlight('joints')
  const ids = new Set<string>()
  const joints: PowerLineJoint[] = []
  for (const rawJoint of raw.joints) {
    const j = expectPlainRecordAsGiven(rawJoint, ['id', 'conductorId', 'alongM', 'halfLengthM', 'centiKelvin'], () => failPowerLineFlight('joint'))
    if (typeof j.id !== 'string' || !/^[a-z][a-z0-9-]{0,23}$/.test(j.id) || ids.has(j.id) || typeof j.conductorId !== 'string' || !line.conductors.some(k => k.id === j.conductorId)) failPowerLineFlight('joint identity')
    ids.add(j.id)
    if (!(typeof j.alongM === 'number' && Number.isFinite(j.alongM) && j.alongM >= 0 && j.alongM <= plan.spanM)
      || !(typeof j.halfLengthM === 'number' && Number.isFinite(j.halfLengthM) && j.halfLengthM > 0 && j.halfLengthM <= 2)
      || !(typeof j.centiKelvin === 'number' && Number.isInteger(j.centiKelvin) && j.centiKelvin >= 25000 && j.centiKelvin <= 50000)) failPowerLineFlight('joint')
    joints.push({ ...j } as unknown as PowerLineJoint)
  }
  return { config: { version: 1, line, joints, exposureTimeUs, power: { ...rawPower } as unknown as PowerLineFlightConfig['power'] }, plan }
}

/** The mission the runtime flies: every station, home, and one landing route if a photo is not confirmed. */
export function compilePowerLineMission(config: PowerLineFlightConfig, plan: PowerLinePlan) {
  const speed = plan.config.speedMps, route = plan.routeM
  const spatial = { acceptanceM: .35, maxArrivalSpeedMps: .25, settleMs: 600 }
  // Straight time at the declared speed, then room to slow down and settle.
  const timeoutMs = (from: SensorVector, to: SensorVector) => Math.ceil((lineDistance(from, to) / speed * 1.6 + 7) * 1000)
  const climbM = route[1]!, tasks: VehicleMissionTask[] = [{ id: 'start', kind: 'start', next: 'climb' }, { id: 'climb', kind: 'takeoff', positionM: [...climbM], ...spatial, timeoutMs: timeoutMs(route[0]!, climbM), next: plan.stations[0]!.id }]
  const headings = new Map<string, number>()
  let from = climbM
  plan.stations.forEach((s, i) => {
    tasks.push({ id: s.id, kind: 'waypoint', positionM: [...s.positionM], ...spatial, timeoutMs: timeoutMs(from, s.positionM), next: `photo-${i + 1}` },
      { id: `photo-${i + 1}`, kind: 'payload', operation: 'camera-still', containerId: null, timeoutMs: 1000, next: plan.stations[i + 1]?.id ?? 'home', onFailure: 'divert' })
    from = s.positionM
  })
  const homeM = route.at(-2)!, ground = route.at(-1)!
  const geometry = createPowerLineGeometry(plan.config)
  const launchFrac = Math.max(0, Math.min(1, geometry.toSpan(ground).x / plan.spanM))
  const launchGroundDown = plan.config.towers[0].baseM[2] + (plan.config.towers[1].baseM[2] - plan.config.towers[0].baseM[2]) * launchFrac
  const groundMargin = plan.config.clearance.bodyRadiusM + plan.config.clearance.positionBoundM
  // Both ways home stop low over the launch point first while preserving ground clearance.
  const divertDown = Math.max(homeM[2], Math.min(ground[2] - 1.5, launchGroundDown - groundMargin))
  const approachM: SensorVector = [ground[0], ground[1], divertDown], divertM: SensorVector = [...approachM]
  tasks.push({ id: 'home', kind: 'waypoint', positionM: [...homeM], ...spatial, timeoutMs: timeoutMs(from, homeM), next: 'approach' }, { id: 'approach', kind: 'waypoint', positionM: approachM, ...spatial, timeoutMs: timeoutMs(homeM, approachM), next: 'land' }, { id: 'land', kind: 'land', positionM: [ground[0], ground[1], 0], ...spatial, timeoutMs: timeoutMs(approachM, ground) },
    { id: 'divert', kind: 'waypoint', positionM: divertM, ...spatial, timeoutMs: Math.max(...plan.stations.map(s => timeoutMs(s.positionM, divertM))), next: 'divert-land' }, { id: 'divert-land', kind: 'land', positionM: [ground[0], ground[1], 0], ...spatial, timeoutMs: timeoutMs(divertM, ground) })
  for (const t of tasks) headings.set(t.id, plan.stations[0]!.headingRad)
  // The estimate may sit slightly below ground at touchdown, so the lower limit has the same room.
  const margin = plan.config.clearance.positionBoundM + 1
  const fence = { radiusM: Math.ceil(Math.max(...route.map(p => Math.hypot(p[0], p[1]))) + margin), minDownM: Math.floor(Math.min(...route.map(p => p[2])) - margin), maxDownM: plan.config.clearance.positionBoundM }
  const mission: VehicleMissionPlan = { version: 2, vehicle: 'quadcopter', id: plan.config.id, frame: 'LOCAL_NED', altitude: 'ORIGIN_RELATIVE_DOWN', terrain: 'DECLARED_MODEL_SURFACE', origin: { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 }, fence, rallyM: [...homeM], power: { ...config.power, maxW: 600 }, start: 'start', tasks }
  return { mission, headings, divertM }
}

/** Pinhole camera held level at the aircraft's heading, with one fixed pitch toward the conductor. */
export function lineCamera(positionM: SensorVector, yawRad: number, pitchRad: number, focalPx: number) {
  const cy = Math.cos(yawRad), sy = Math.sin(yawRad), cp = Math.cos(pitchRad), sp = Math.sin(pitchRad)
  const forward: SensorVector = [cp * cy, cp * sy, -sp], right: SensorVector = [-sy, cy, 0], down: SensorVector = [sp * cy, sp * sy, cp]
  const dot = (a: SensorVector, b: SensorVector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  return {
    project(p: SensorVector) {
      const d: SensorVector = [p[0] - positionM[0], p[1] - positionM[1], p[2] - positionM[2]], depth = dot(d, forward)
      return { depth, x: powerLineRaster.width / 2 + focalPx * dot(d, right) / depth, y: powerLineRaster.height / 2 + focalPx * dot(d, down) / depth }
    },
  }
}
type LineGeometry = ReturnType<typeof createPowerLineGeometry>
/** Along-span distance where a conductor crosses one image column. Image x is monotonic along the span here. */
export function columnCrossing(geometry: LineGeometry, k: LineGeometry['conductors'][number], swingRad: number, camera: ReturnType<typeof lineCamera>, column: number, aroundM: number, focalPx: number) {
  const clampedAlongM = Math.max(0, Math.min(geometry.spanM, aroundM))
  const center = camera.project(geometry.conductorPoint(k, clampedAlongM, swingRad))
  const reach = 2 * powerLineRaster.width / focalPx * (Math.max(Math.abs(center.depth), Math.abs(geometry.toSpan(geometry.conductorPoint(k, clampedAlongM)).lateral)) + 40)
  let lo = Math.max(0, aroundM - reach), hi = Math.min(geometry.spanM, aroundM + reach)
  if (lo >= hi) return null
  const at = (x: number) => camera.project(geometry.conductorPoint(k, x, swingRad))
  let first = at(lo), last = at(hi)
  // Clip [lo, hi] to the positive-depth half-space so wide-angle views or moderate yaw do not drop visible spans.
  if (first.depth <= 1e-3 || last.depth <= 1e-3) {
    let mid: number | null = Math.max(lo, Math.min(hi, aroundM))
    if (at(mid).depth <= 1e-3) {
      mid = null
      if (first.depth > 1e-3) mid = lo
      else if (last.depth > 1e-3) mid = hi
      else {
        for (let step = 1; step <= 7; step++) {
          const sample = lo + (hi - lo) * step / 8
          if (at(sample).depth > 1e-3) { mid = sample; break }
        }
      }
      if (mid === null) return null
    }
    if (first.depth <= 1e-3) {
      let a = lo, b = mid
      for (let i = 0; i < 30; i++) { const m = (a + b) / 2; if (at(m).depth <= 1e-3) a = m; else b = m }
      lo = b; first = at(lo)
    }
    if (last.depth <= 1e-3) {
      let a = mid, b = hi
      for (let i = 0; i < 30; i++) { const m = (a + b) / 2; if (at(m).depth <= 1e-3) b = m; else a = m }
      hi = a; last = at(hi)
    }
    if (first.depth <= 1e-3 || last.depth <= 1e-3 || lo >= hi) return null
  }
  const rising = last.x > first.x
  if ((first.x - column) * (last.x - column) > 0) return null
  for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (at(m).x > column === rising) hi = m; else lo = m }
  const alongM = (lo + hi) / 2
  return { alongM, ...at(alongM) }
}
/** Visible and ideal thermal pixels of every conductor, nearest first. Zero thermal is background. */
function renderLine(geometry: LineGeometry, config: PowerLineFlightConfig, swing: (k: LineGeometry['conductors'][number]) => number, positionM: SensorVector, yawRad: number, pitchRad: number) {
  const { width, height } = powerLineRaster, focalPx = config.line.camera.focalPx, camera = lineCamera(positionM, yawRad, pitchRad, focalPx)
  const rgba = new Uint8Array(width * height * 4), thermalCentiKelvin = new Uint16Array(width * height), depths = new Float64Array(width * height).fill(Infinity)
  for (let o = 0; o < rgba.length; o += 4) {
    rgba[o] = 150
    rgba[o + 1] = 178
    rgba[o + 2] = 205
    rgba[o + 3] = 255
  }
  const aroundM = geometry.toSpan(positionM).x
  for (const k of geometry.conductors) {
    const swingRad = swing(k)
    for (let x = 0; x < width; x++) {
      const hit = columnCrossing(geometry, k, swingRad, camera, x + .5, aroundM, focalPx)
      if (!hit) continue
      const half = Math.max(.5, k.diameterM / 2 * focalPx / hit.depth)
      const joint = config.joints.find(j => j.conductorId === k.id && Math.abs(j.alongM - hit.alongM) <= j.halfLengthM)
      for (let y = Math.max(0, Math.round(hit.y - half)); y < Math.min(height, Math.round(hit.y + half)); y++) {
        const index = y * width + x
        if (hit.depth >= depths[index]!) continue
        depths[index] = hit.depth
        const shade = Math.round(35 * (1 - Math.abs(y + .5 - hit.y) / (half + .5)))
        const o = index * 4
        if (joint) {
          rgba[o] = 104 + shade
          rgba[o + 1] = 88 + shade
          rgba[o + 2] = 70 + shade
        }
        else {
          rgba[o] = 58 + shade
          rgba[o + 1] = 62 + shade
          rgba[o + 2] = 66 + shade
        }
        rgba[o + 3] = 255
        thermalCentiKelvin[index] = joint?.centiKelvin ?? ambientCentiKelvin + 200
      }
    }
  }
  return { rgba, thermalCentiKelvin }
}
const yawOf = ([w, x, y, z]: readonly [number, number, number, number]) => Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))

/** Quality from the estimated pose, the declared line in still air and the recorded pixels. */
export function powerLineCaptureQuality(config: PowerLineFlightConfig, plan: PowerLinePlan, capture: Omit<PowerLineCapture, 'quality'>): PowerLineCapture['quality'] {
  const { line } = config, geometry = createPowerLineGeometry(line), station = plan.stations.find(s => s.id === capture.stationId) ?? failPowerLineFlight('unknown station')
  const conductorRanges = geometry.conductors.map(k => lineDistance(capture.positionM, geometry.conductorPoint(k, station.alongM)))
  const gsdRangeM = line.camera.gsdScope === 'all' ? Math.max(...conductorRanges) : Math.min(...conductorRanges)
  const gsdM = gsdRangeM / line.camera.focalPx
  const minGsdM = Math.min(...conductorRanges) / line.camera.focalPx
  let covered = 0
  for (let x = 0; x < capture.width; x++) for (let y = 0; y < capture.height; y++) if (capture.thermalCentiKelvin[y * capture.width + x] !== 0) { covered++; break }
  const blurPx = minGsdM > 0 ? capture.velocityMps * config.exposureTimeUs / 1e6 / minGsdM : Infinity
  const stationOffsetM = lineDistance(capture.positionM, station.positionM)
  const spanFraction = capture.width > 0 ? covered / capture.width : 0
  const reasons: string[] = []
  if (!(gsdM > 0) || gsdM > line.camera.maxGsdM) reasons.push('gsd')
  if (!Number.isFinite(blurPx) || blurPx > 1) reasons.push('motion-blur')
  if (stationOffsetM > line.clearance.positionBoundM) reasons.push('station-offset')
  if (spanFraction < .9) reasons.push('conductor-not-in-frame')
  return { qualified: reasons.length === 0, reasons, gsdM, blurPx, stationOffsetM, spanFraction }
}

export function simulatePowerLineFlight(input: unknown, options: { scenario?: PowerLineScenario, visitId?: string } = {}): PowerLineFlight {
  const { config, plan } = validatePowerLineFlightConfig(input), scenario = options.scenario ?? 'nominal', visitId = options.visitId ?? 'line-visit-1'
  if (!powerLineScenarios.includes(scenario) || !/^[a-z][a-z0-9-]{0,63}$/.test(visitId)) failPowerLineFlight('scenario or visit')
  const geometry = createPowerLineGeometry(plan.config), line = plan.config, { mission, headings, divertM } = compilePowerLineMission(config, plan)
  // Any station may have to divert, so each of those legs needs the same clearance as the route.
  const groundDown = (p: SensorVector) => {
    const frac = Math.max(0, Math.min(1, geometry.toSpan(p).x / geometry.spanM))
    return line.towers[0].baseM[2] + (line.towers[1].baseM[2] - line.towers[0].baseM[2]) * frac
  }
  const groundMargin = line.clearance.bodyRadiusM + line.clearance.positionBoundM
  for (const s of plan.stations) for (let i = 0, steps = Math.max(1, Math.ceil(lineDistance(s.positionM, divertM) / .25)); i <= steps; i++) {
    const p = s.positionM.map((n, axis) => n + (divertM[axis]! - n) * i / steps) as SensorVector
    if (Math.min(...geometry.conductors.map(k => geometry.conductorDistance(p, k))) < plan.requiredConductorClearanceM
      || Math.min(...line.towers.map(t => geometry.towerDistance(p, t))) < plan.requiredTowerClearanceM
      || p[2] + groundMargin > groundDown(p) + 1e-9) failPowerLineFlight('diversion is not clear')
  }
  const touchdownM: SensorVector = [divertM[0], divertM[1], 0]
  for (let i = 0, steps = Math.max(1, Math.ceil(lineDistance(divertM, touchdownM) / .25)); i <= steps; i++) {
    const p = divertM.map((n, axis) => n + (touchdownM[axis]! - n) * i / steps) as SensorVector
    if (Math.min(...geometry.conductors.map(k => geometry.conductorDistance(p, k))) < plan.requiredConductorClearanceM
      || Math.min(...line.towers.map(t => geometry.towerDistance(p, t))) < plan.requiredTowerClearanceM) failPowerLineFlight('diversion landing leg is not clear')
  }
  const facing = plan.stations[0]!.headingRad, windSign = scenario === 'wind-toward-line' ? 1 : scenario === 'wind-from-line' ? -1 : 0
  // Gusts are part of the design wind: the peak equals it, so the planned swing stays the outer limit.
  const windMps = (atMs: number) => windSign * line.wind.speedMps / 1.3 * Math.max(0, Math.min(1, (atMs - 6000) / 3000)) * (1 + .3 * Math.sin(atMs / 1300))
  const towardLine: SensorVector = [Math.cos(facing), Math.sin(facing), 0], lateralSign = towardLine[0] * geometry.right[0] + towardLine[1] * geometry.right[1]
  const swingAt = (atMs: number) => {
    const speed = windMps(atMs)
    return (k: LineGeometry['conductors'][number]) => Math.sign(speed * lateralSign) * conductorBlowoutRad(k, { ...line.wind, speedMps: Math.abs(speed) })
  }
  const flightScenario = scenario === 'position-loss' || scenario === 'rc-override' ? scenario : 'nominal', profile = createMultirotorProfile(flightScenario), baseFaults = profile.faults
  profile.mission = mission; profile.authorityFence = { ...mission.fence }; profile.scenario = scenario; profile.scenarios = [...powerLineScenarios]
  profile.name = 'Owned modeled power-line inspection'
  profile.gravityCorrection = 'gnss-acceleration'
  if (scenario === 'navigation-degraded') profile.sensorErrors = degradedNavigation
  const midFlightMs = 30000
  profile.faults = (selected, atMs, phase) => {
    if (selected !== scenario) throw new TypeError('Power-line scenario changed after capture')
    const speed = windMps(atMs), active = atMs >= midFlightMs
    return { ...(active ? baseFaults(flightScenario, atMs, phase) : {}), windMps: towardLine.map(n => n * speed) as SensorVector }
  }
  const captures: PowerLineCapture[] = [], path: PowerLineFlight['path'] = []
  let minimumConductorM = Infinity, minimumTowerM = Infinity, maximumRouteErrorM = 0
  let context: VehicleControllerContext | null = null, pending: { command: VehiclePayloadCommand, exposeAtMs: number } | null = null, ready: { atMs: number, ack: VehiclePayloadAck } | null = null
  const legs: [SensorVector, SensorVector][] = [...plan.routeM.slice(1).map((p, i): [SensorVector, SensorVector] => [plan.routeM[i]!, p]), ...plan.stations.map((s): [SensorVector, SensorVector] => [s.positionM, divertM]), [divertM, [divertM[0], divertM[1], 0]]]
  function expose(state: VehiclePlantState, atMs: number, command: VehiclePayloadCommand) {
    const estimate = context?.estimate.localPosition, quaternion = context?.measurementPose?.quaternionWxyz
    if (!estimate || !quaternion) return
    const station = plan.stations.find((_, i) => `photo-${i + 1}` === command.taskId)!
    // Aim at the still conductor from the planned station; the camera itself looks from where it really is.
    const pitchRad = Math.atan2(0 - line.heightOffsetM, line.standOffM), image = renderLine(geometry, config, swingAt(atMs), state.positionM, yawOf(state.quaternionWxyz), pitchRad)
    const capture = { id: `capture-${captures.length + 1}`, stationId: station.id, capturedAtMs: atMs, acknowledgedAtMs: atMs + 40, positionM: [...estimate.positionM] as SensorVector, yawRad: yawOf(quaternion), pitchRad, velocityMps: Math.hypot(...estimate.velocityMps), ...powerLineRaster, ...image }
    captures.push({ ...capture, quality: powerLineCaptureQuality(config, plan, capture) })
    ready = { atMs: atMs + 40, ack: { eventId: command.eventId, taskId: command.taskId, operation: command.operation, containerId: null, capturedAtMs: atMs, reference: command.reference, positionM: [...capture.positionM], outcome: 'confirmed' } }
  }
  const base = createMultirotorSession
  // One run owns one aircraft. Without ground friction, wind would slide it away after touchdown.
  let plant: VehiclePlant | null = null
  profile.createSession = () => ({
    ...base({ nominalMassKg: multirotorModel.massKg, horizontalSpeedLimitMps: line.speedMps, headingByTaskRad: headings }),
    createPlant: () => plant ??= createMultirotorPlant(createRigidBody({ positionM: [0, 0, -.1], groundDownM: -.1, groundFriction: .6 })),
    createPayload: () => ({
      observe(next) { context = structuredClone(next) },
      request(command) { if (scenario !== 'camera-loss' || captures.length === 0) pending = { command: structuredClone(command), exposeAtMs: command.issuedAtMs + 20 } },
      poll(nowMs) { if (!ready || nowMs < ready.atMs) return null; const { ack } = ready; ready = null; return ack },
      close() { pending = null; ready = null },
    }),
    observeIndependent(state, atMs) {
      if (pending && atMs >= pending.exposeAtMs) { const { command } = pending; pending = null; expose(state, atMs, command) }
      if (atMs % 20 !== 0 || state.onSurface) return
      const swing = swingAt(atMs), body = line.clearance.bodyRadiusM
      const conductorM = Math.min(...geometry.conductors.map((k) => { const angle = swing(k); return geometry.conductorDistance(state.positionM, k, [angle, angle]) })) - body
      minimumConductorM = Math.min(minimumConductorM, conductorM)
      minimumTowerM = Math.min(minimumTowerM, ...line.towers.map(t => geometry.towerDistance(state.positionM, t) - body))
      maximumRouteErrorM = Math.max(maximumRouteErrorM, Math.min(...legs.map(([a, b]) => segmentDistance(state.positionM, a, b))))
      if (atMs % 200 === 0) path.push({ atMs, positionM: [...state.positionM], taskId: context?.mission.taskId ?? 'start', conductorM })
    },
  })
  const missionActions = scenario === 'pause-resume' ? [{ atMs: midFlightMs, action: 'pause' as const }, { atMs: midFlightMs + 4000, action: 'resume' as const }] : undefined
  // Three more seconds after the host stops: the board has to go quiet, and a stopped aircraft falls.
  const run = runVehicleSimulation(profile, { scenario, seconds: 180, neutralTailMs: 3000, ...(missionActions ? { missionActions } : {}) })
  const missingStations = plan.stations.filter(s => !captures.some(c => c.stationId === s.id)).map(s => s.id), diverted = run.status === 'completed' && run.mission.payloadFailure !== undefined
  return {
    version: 1, evidence: 'owned-power-line-physics-simulation', physicalFlightEnabled: false, physicalInspectionVerified: false, visitId, scenario, config, plan, mission,
    status: diverted ? 'diverted' : run.status === 'completed' ? 'completed' : run.status === 'blocked' ? 'blocked' : 'incomplete', reason: run.fault ?? run.mission.reason, captures, missingStations,
    minimumConductorM: Number.isFinite(minimumConductorM) ? minimumConductorM : null, minimumTowerM: Number.isFinite(minimumTowerM) ? minimumTowerM : null, approachDistanceKept: Number.isFinite(minimumConductorM) && minimumConductorM >= line.minimumApproachM,
    boardNeutral: run.board.actuators.length === 4 && run.board.actuators.every(n => n === 0) && run.board.expiresAtMs === null,
    maximumRouteErrorM, positionBoundKept: maximumRouteErrorM <= line.clearance.positionBoundM, path,
  }
}

/** One short 50 m span with three conductors. Illustrative numbers, not a surveyed or rated line. */
export function examplePowerLineFlight(): PowerLineFlightConfig {
  return {
    version: 1,
    line: {
      version: 1, id: 'example-span',
      towers: [{ id: 'pole-a', baseM: [-25, -14, 0], radiusM: .3, heightM: 11 }, { id: 'pole-b', baseM: [25, -14, 0], radiusM: .3, heightM: 11 }],
      conductors: [{ id: 'phase-1', lateralM: -1.2, attachmentHeightM: 10, diameterM: .02, unitWeightNpm: 8 }, { id: 'phase-2', lateralM: 0, attachmentHeightM: 10.6, diameterM: .02, unitWeightNpm: 8 }, { id: 'phase-3', lateralM: 1.2, attachmentHeightM: 10, diameterM: .02, unitWeightNpm: 8 }],
      horizontalTensionN: 3000, minimumApproachM: 3, side: 'right', standOffM: 7.5, heightOffsetM: 0, stationFractions: [.3, .5, .7], launchM: [0, 0, 0], speedMps: 1.5,
      clearance: { bodyRadiusM: .35, positionBoundM: 1, reactionMs: 500, brakingAccelerationMps2: 2, towerSeparationM: 3 },
      wind: { speedMps: 3, airDensityKgM3: 1.225, dragCoefficient: 1 }, camera: { focalPx: 1500, maxGsdM: .006 },
    },
    joints: [{ id: 'mid-joint', conductorId: 'phase-3', alongM: 25, halfLengthM: .15, centiKelvin: 33315 }],
    exposureTimeUs: 1000, power: { availableWh: 80, reservePercent: 30 },
  }
}
