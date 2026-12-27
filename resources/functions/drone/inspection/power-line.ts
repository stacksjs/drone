/**
 * Stand-off inspection planning for one overhead power-line span.
 *
 * Geometry is LOCAL_NED with down positive. The span runs from tower A to tower B. Each conductor
 * hangs as a catenary between its attachment points, with a horizontal tension shared by the span.
 * Wind swings a conductor about the chord between its attachments ("blowout"), and the route must
 * keep its clearance from every position inside that swing. The planner flies a line beside the span
 * at a declared stand-off from the outermost conductor on one side, following the sag, and checks
 * every straight leg, from launch to launch, against every conductor and both towers.
 *
 * The minimum approach distance is declared by the operator for the line's voltage and procedures.
 * Nothing here reads a regulatory table, measures a line or authorises live-line work.
 */
import type { SensorVector } from '../sensors/types'
import { isPlainRecord } from '../shared/plain-data'

export interface PowerLineConductor { id: string, lateralM: number, attachmentHeightM: number, diameterM: number, unitWeightNpm: number }
export interface PowerLineTower { id: string, baseM: SensorVector, radiusM: number, heightM: number }
export interface PowerLineInspectionConfig {
  version: 1
  id: string
  towers: [PowerLineTower, PowerLineTower]
  conductors: PowerLineConductor[]
  horizontalTensionN: number
  minimumApproachM: number
  side: 'left' | 'right'
  standOffM: number
  heightOffsetM: number
  stationFractions: number[]
  launchM: SensorVector
  speedMps: number
  clearance: { bodyRadiusM: number, positionBoundM: number, reactionMs: number, brakingAccelerationMps2: number, towerSeparationM: number }
  wind: { speedMps: number, airDensityKgM3: number, dragCoefficient: number }
  camera: { focalPx: number, maxGsdM: number, gsdScope?: 'nearest' | 'all' }
}
export interface PowerLineStation { id: string, alongM: number, positionM: SensorVector, conductorRangeM: number, gsdM: number, headingRad: number }
export interface PowerLinePlan {
  version: 1
  config: PowerLineInspectionConfig
  spanM: number
  stations: PowerLineStation[]
  routeM: SensorVector[]
  sagM: Record<string, number>
  blowoutRad: Record<string, number>
  requiredConductorClearanceM: number
  requiredTowerClearanceM: number
  minimumConductorClearanceM: number
  minimumTowerClearanceM: number
  feasible: boolean
  reasons: string[]
  assumptions: string[]
}

function fail(reason: string): never { throw new RangeError(`Invalid power-line inspection: ${reason}`) }
function bounded(v: unknown, min: number, max: number, name: string): asserts v is number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) fail(name)
}
function id(v: unknown): void { if (typeof v !== 'string' || !/^[a-z][a-z0-9-]{0,23}$/.test(v)) fail('identifier') }
function vector(v: unknown, name: string): asserts v is SensorVector {
  if (!Array.isArray(v) || v.length !== 3 || v.some(n => typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > 1e5)) fail(name)
}

/** A catenary between heights hA (at 0) and hB (at L), both measured up, with parameter a = H / w. */
export function powerLineCatenary(spanM: number, heightAM: number, heightBM: number, parameterM: number) {
  bounded(spanM, 1, 2000, 'span'); bounded(heightAM, -1e4, 1e4, 'attachment height A'); bounded(heightBM, -1e4, 1e4, 'attachment height B'); bounded(parameterM, 10, 1e6, 'catenary parameter')
  if (spanM / (2 * parameterM) > 10) fail('catenary steepness')
  const coshMinus1 = (u: number) => 2 * Math.sinh(u / 2) ** 2
  const lowestAlongM = spanM / 2 - parameterM * Math.asinh((heightBM - heightAM) / (2 * parameterM * Math.sinh(spanM / (2 * parameterM))))
  const lowestHeightM = heightAM - parameterM * coshMinus1(lowestAlongM / parameterM)
  const heightAt = (x: number) => lowestHeightM + parameterM * coshMinus1((x - lowestAlongM) / parameterM)
  // Sag is measured vertically below the straight chord between the attachments.
  const sagBelowChordAt = (x: number) => Math.max(0, heightAM + (heightBM - heightAM) * x / spanM - heightAt(x))
  // Exact extremum where d/dx [chord(x) - heightAt(x)] = 0, clamped to [0, spanM].
  const xStar = Math.max(0, Math.min(spanM, lowestAlongM + parameterM * Math.asinh((heightBM - heightAM) / spanM)))
  const maximumSagM = sagBelowChordAt(xStar)
  return { parameterM, lowestAlongM, lowestHeightM, heightAt, sagBelowChordAt, maximumSagM }
}

/** Steady swing angle of a conductor under a perpendicular wind: the angle of wind load to weight. */
export function conductorBlowoutRad(conductor: Pick<PowerLineConductor, 'diameterM' | 'unitWeightNpm'>, wind: PowerLineInspectionConfig['wind']) {
  const windLoadNpm = 0.5 * wind.airDensityKgM3 * wind.speedMps ** 2 * wind.dragCoefficient * conductor.diameterM
  return Math.atan2(windLoadNpm, conductor.unitWeightNpm)
}

function validate(input: unknown): PowerLineInspectionConfig {
  if (!isPlainRecord(input)) fail('config')
  const c = input as unknown as PowerLineInspectionConfig
  if (c.version !== 1) fail('version'); id(c.id)
  if (!Array.isArray(c.towers) || c.towers.length !== 2) fail('two towers required')
  const towerIds = new Set<string>()
  for (const t of c.towers) {
    if (!isPlainRecord(t)) fail('tower')
    id(t.id)
    if (towerIds.has(t.id)) fail('duplicate tower')
    towerIds.add(t.id)
    vector(t.baseM, 'tower base'); bounded(t.radiusM, 0.2, 10, 'tower radius'); bounded(t.heightM, 5, 150, 'tower height')
  }
  if (!Array.isArray(c.conductors) || c.conductors.length < 1 || c.conductors.length > 8) fail('conductor count')
  const ids = new Set<string>()
  for (const k of c.conductors) {
    if (!isPlainRecord(k)) fail('conductor')
    id(k.id); if (ids.has(k.id)) fail('duplicate conductor'); ids.add(k.id)
    bounded(k.lateralM, -20, 20, 'conductor lateral offset'); bounded(k.diameterM, 0.003, 0.1, 'conductor diameter'); bounded(k.unitWeightNpm, 0.5, 100, 'conductor weight')
    if (c.towers.some(t => k.attachmentHeightM > t.heightM)) fail('attachment above tower')
    bounded(k.attachmentHeightM, 3, 150, 'attachment height')
  }
  bounded(c.horizontalTensionN, 500, 200000, 'horizontal tension'); bounded(c.minimumApproachM, 0.5, 15, 'minimum approach distance')
  for (const k of c.conductors) {
    const a = c.horizontalTensionN / k.unitWeightNpm
    if (!Number.isFinite(a) || a < 10 || a > 1e6) fail('tension-to-weight ratio')
  }
  if (c.side !== 'left' && c.side !== 'right') fail('side')
  bounded(c.standOffM, 0, 100, 'stand-off'); bounded(c.heightOffsetM, -20, 20, 'height offset')
  if (!Array.isArray(c.stationFractions) || c.stationFractions.length < 1 || c.stationFractions.length > 32) fail('station count')
  c.stationFractions.forEach((f, i) => { bounded(f, 0.05, 0.95, 'station fraction'); if (i && f <= c.stationFractions[i - 1]!) fail('stations must advance along the span') })
  vector(c.launchM, 'launch'); bounded(c.speedMps, 0.2, 15, 'speed')
  const cl = c.clearance
  if (!isPlainRecord(cl)) fail('clearance')
  bounded(cl.bodyRadiusM, 0.1, 2, 'body radius'); bounded(cl.positionBoundM, 0.05, 10, 'position bound'); bounded(cl.reactionMs, 50, 2000, 'reaction time'); bounded(cl.brakingAccelerationMps2, 0.5, 10, 'braking acceleration'); bounded(cl.towerSeparationM, 0.5, 20, 'tower separation')
  if (!isPlainRecord(c.wind)) fail('wind')
  bounded(c.wind.speedMps, 0, 40, 'wind speed'); bounded(c.wind.airDensityKgM3, 0.5, 1.5, 'air density'); bounded(c.wind.dragCoefficient, 0.5, 2, 'drag coefficient')
  if (!isPlainRecord(c.camera)) fail('camera')
  bounded(c.camera.focalPx, 100, 50000, 'focal length'); bounded(c.camera.maxGsdM, 0.0001, 0.1, 'GSD')
  if (c.camera.gsdScope !== undefined && c.camera.gsdScope !== 'nearest' && c.camera.gsdScope !== 'all') fail('GSD scope')
  return structuredClone(c)
}

type PowerLineCurve = PowerLineConductor & { curve: ReturnType<typeof powerLineCatenary>, blowoutRad: number }
/** One span's shape, shared by the planner, the modeled camera and the measured flight clearance. */
export function createPowerLineGeometry(c: PowerLineInspectionConfig) {
  const [a, b] = c.towers
  const dn = b.baseM[0] - a.baseM[0], de = b.baseM[1] - a.baseM[1], spanM = Math.hypot(dn, de)
  if (spanM < 20 || spanM > 1000) fail('span length')
  const along: [number, number] = [dn / spanM, de / spanM]
  // Right of the direction of travel from A to B in NED (north, east) is (-east, north).
  const right: [number, number] = [-along[1], along[0]]
  const sideSign = c.side === 'right' ? 1 : -1
  const groundA = -a.baseM[2], groundB = -b.baseM[2]
  const conductors = c.conductors.map(k => {
    const curve = powerLineCatenary(spanM, groundA + k.attachmentHeightM, groundB + k.attachmentHeightM, c.horizontalTensionN / k.unitWeightNpm)
    return { ...k, curve, blowoutRad: conductorBlowoutRad(k, c.wind) }
  })
  const toNed = (x: number, lateral: number, up: number): SensorVector => [a.baseM[0] + along[0] * x + right[0] * lateral, a.baseM[1] + along[1] * x + right[1] * lateral, -up]
  const toSpan = (p: SensorVector) => { const n = p[0] - a.baseM[0], e = p[1] - a.baseM[1]; return { x: n * along[0] + e * along[1], lateral: n * right[0] + e * right[1], up: -p[2] } }

  /** A conductor's centre at one along-span distance, swung by an angle toward positive lateral. */
  function conductorPoint(k: PowerLineCurve, x: number, swingRad = 0): SensorVector {
    const sag = k.curve.sagBelowChordAt(x)
    return toNed(x, k.lateralM + sag * Math.sin(swingRad), k.curve.heightAt(x) + sag * (1 - Math.cos(swingRad)))
  }

  // Distance from a point to one conductor's swing envelope. At along-span x the conductor sits on
  // an arc of radius sag(x) about its chord point, within the swing range from vertical. By default
  // that is the blowout angle either way; one angle twice gives the distance to a known position.
  function conductorDistance(p: SensorVector, k: PowerLineCurve, swing: readonly [number, number] = [-k.blowoutRad, k.blowoutRad]) {
    const q = toSpan(p)
    const inPlane = (x: number) => {
      const chordUp = k.curve.heightAt(x) + k.curve.sagBelowChordAt(x), sag = k.curve.sagBelowChordAt(x)
      const dl = q.lateral - k.lateralM, du = q.up - chordUp
      const distAt = (theta: number) => Math.hypot(dl - sag * Math.sin(theta), du + sag * Math.cos(theta))
      // Angle from straight down toward +lateral; if outside [swing[0], swing[1]], check both arc endpoints.
      const alpha = Math.atan2(dl, -du)
      if (alpha >= swing[0] && alpha <= swing[1]) return distAt(alpha)
      return Math.min(distAt(swing[0]), distAt(swing[1]))
    }
    const at = (x: number) => Math.hypot(q.x - x, inPlane(x))
    const x0 = Math.max(0, Math.min(spanM, q.x)), d0 = at(x0)
    // No conductor point beyond |dx| = d0 can be nearer: search that window, then refine.
    const lo = Math.max(0, q.x - d0), hi = Math.min(spanM, q.x + d0)
    let best = x0, bestD = d0
    const steps = Math.max(8, Math.ceil((hi - lo) / 0.5))
    for (let i = 0; i <= steps; i++) { const x = lo + (hi - lo) * i / steps, d = at(x); if (d < bestD) { bestD = d; best = x } }
    let l = Math.max(lo, best - (hi - lo) / steps), r = Math.min(hi, best + (hi - lo) / steps)
    for (let i = 0; i < 40; i++) { const m1 = l + (r - l) / 3, m2 = r - (r - l) / 3; if (at(m1) < at(m2)) r = m2; else l = m1 }
    return Math.max(0, Math.min(bestD, at((l + r) / 2)) - k.diameterM / 2)
  }
  // Distance from a point to a tower, modelled as a vertical cylinder from its base to its top.
  function towerDistance(p: SensorVector, t: PowerLineTower) {
    const radial = Math.max(0, Math.hypot(p[0] - t.baseM[0], p[1] - t.baseM[1]) - t.radiusM)
    const up = -p[2], bottom = -t.baseM[2], top = bottom + t.heightM
    const vertical = up > top ? up - top : up < bottom ? bottom - up : 0
    return Math.hypot(radial, vertical)
  }
  return { spanM, right, sideSign, conductors, toNed, toSpan, conductorPoint, conductorDistance, towerDistance }
}

/** Compile one span into an inspection route and prove (or refute) its clearances. */
export function planPowerLineInspection(input: unknown): PowerLinePlan {
  const c = validate(input)
  const { spanM, right, sideSign, conductors, toNed, toSpan, conductorDistance, towerDistance } = createPowerLineGeometry(c)
  // Minimum of a point distance along a straight leg: sample every 0.25 m, then refine.
  function legMinimum(from: SensorVector, to: SensorVector, distance: (p: SensorVector) => number) {
    const length = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2])
    const point = (s: number): SensorVector => [from[0] + (to[0] - from[0]) * s, from[1] + (to[1] - from[1]) * s, from[2] + (to[2] - from[2]) * s]
    const steps = Math.max(1, Math.ceil(length / 0.25))
    let best = 0, bestD = Infinity
    for (let i = 0; i <= steps; i++) { const d = distance(point(i / steps)); if (d < bestD) { bestD = d; best = i / steps } }
    let l = Math.max(0, best - 1 / steps), r = Math.min(1, best + 1 / steps)
    for (let i = 0; i < 40; i++) { const m1 = l + (r - l) / 3, m2 = r - (r - l) / 3; if (distance(point(m1)) < distance(point(m2))) r = m2; else l = m1 }
    return Math.min(bestD, distance(point((l + r) / 2)))
  }

  // Stations sit beside the outermost conductor on the chosen side, following its sag.
  const outer = conductors.reduce((o, k) => sideSign * k.lateralM > sideSign * o.lateralM ? k : o)
  const stationLateral = outer.lateralM + sideSign * c.standOffM
  const gsdScope = c.camera.gsdScope ?? 'nearest'
  const stations: PowerLineStation[] = c.stationFractions.map((f, i) => {
    const x = f * spanM, positionM = toNed(x, stationLateral, outer.curve.heightAt(x) + c.heightOffsetM)
    const still = conductors.map(k => { const kq = toNed(x, k.lateralM, k.curve.heightAt(x)); return Math.hypot(positionM[0] - kq[0], positionM[1] - kq[1], positionM[2] - kq[2]) })
    const conductorRangeM = gsdScope === 'all' ? Math.max(...still) : Math.min(...still)
    return { id: `station-${i + 1}`, alongM: x, positionM, conductorRangeM, gsdM: conductorRangeM / c.camera.focalPx, headingRad: Math.atan2(-sideSign * right[1], -sideSign * right[0]) }
  })
  const first = stations[0]!.positionM, last = stations.at(-1)!.positionM
  const routeM: SensorVector[] = [[...c.launchM], [c.launchM[0], c.launchM[1], first[2]], ...stations.map(s => s.positionM), [c.launchM[0], c.launchM[1], last[2]], [...c.launchM]]

  const cl = c.clearance
  const motionM = cl.bodyRadiusM + cl.positionBoundM + c.speedMps * cl.reactionMs / 1000 + c.speedMps ** 2 / (2 * cl.brakingAccelerationMps2)
  const requiredConductorClearanceM = c.minimumApproachM + motionM
  const requiredTowerClearanceM = cl.towerSeparationM + motionM
  let minimumConductorClearanceM = Infinity, minimumTowerClearanceM = Infinity
  for (let i = 1; i < routeM.length; i++) {
    for (const k of conductors) minimumConductorClearanceM = Math.min(minimumConductorClearanceM, legMinimum(routeM[i - 1]!, routeM[i]!, p => conductorDistance(p, k)))
    for (const t of c.towers) minimumTowerClearanceM = Math.min(minimumTowerClearanceM, legMinimum(routeM[i - 1]!, routeM[i]!, p => towerDistance(p, t)))
  }
  const reasons: string[] = []
  if (minimumConductorClearanceM < requiredConductorClearanceM) reasons.push('conductor-clearance')
  if (minimumTowerClearanceM < requiredTowerClearanceM) reasons.push('tower-clearance')
  if (stations.some(s => s.gsdM > c.camera.maxGsdM)) reasons.push('gsd')
  const groundDown = (p: SensorVector) => {
    const frac = Math.max(0, Math.min(1, toSpan(p).x / spanM))
    return c.towers[0].baseM[2] + (c.towers[1].baseM[2] - c.towers[0].baseM[2]) * frac
  }
  const groundMargin = cl.bodyRadiusM + cl.positionBoundM
  let belowGround = routeM.slice(1, -1).some(p => p[2] + groundMargin > groundDown(p))
  for (let i = 2; !belowGround && i < routeM.length - 1; i++) {
    if (legMinimum(routeM[i - 1]!, routeM[i]!, p => groundDown(p) - p[2]) < groundMargin) belowGround = true
  }
  if (belowGround) reasons.push('below-ground')
  return {
    version: 1,
    config: c,
    spanM,
    stations,
    routeM,
    sagM: Object.fromEntries(conductors.map(k => [k.id, k.curve.maximumSagM])),
    blowoutRad: Object.fromEntries(conductors.map(k => [k.id, k.blowoutRad])),
    requiredConductorClearanceM,
    requiredTowerClearanceM,
    minimumConductorClearanceM,
    minimumTowerClearanceM,
    feasible: reasons.length === 0,
    reasons,
    assumptions: [
      'Declared tower positions, attachment heights, tension and conductor properties, never a surveyed line.',
      'Rigid catenaries with one horizontal tension; no thermal elongation, ice, creep or insulator swing.',
      'Steady perpendicular wind swings each conductor rigidly about its chord, up to the blowout angle either way.',
      'The minimum approach distance is operator-declared for the line voltage; no regulatory table is applied.',
      'Towers are vertical cylinders; cross-arms, insulators and guy wires are not modelled.',
    ],
  }
}

/**
 * The stand-off window for a span: the least stand-off that keeps every clearance, and the most that
 * still meets the GSD limit. Clearance grows monotonically with stand-off only on routes that do not
 * cross the span; the search reports `null` when no stand-off up to 100 m clears.
 */
export function powerLineStandOffWindow(input: PowerLineInspectionConfig) {
  const clears = (standOffM: number) => { const p = planPowerLineInspection({ ...input, standOffM }); return !p.reasons.includes('conductor-clearance') && !p.reasons.includes('tower-clearance') && !p.reasons.includes('below-ground') }
  // GSD is range over focal length, and the nearest range grows with stand-off: bisect on the plan.
  const meetsGsd = (standOffM: number) => !planPowerLineInspection({ ...input, standOffM }).reasons.includes('gsd')
  let maximumStandOffM: number | null = null
  if (meetsGsd(0)) {
    let lo = 0, hi = 100
    if (meetsGsd(100)) lo = 100
    for (let i = 0; i < 30 && hi - lo > 0.005; i++) { const m = (lo + hi) / 2; if (meetsGsd(m)) lo = m; else hi = m }
    maximumStandOffM = lo
  }
  let minimumStandOffM: number | null = null
  const searchMax = maximumStandOffM !== null && maximumStandOffM > 0 ? Math.min(100, maximumStandOffM) : 100
  let bracketLo = 0, bracketHi: number | null = null
  if (clears(0)) {
    bracketHi = 0
  }
  else {
    // Coarsely scan (0, searchMax] first so earlier clearing intervals on non-monotonic profiles are never skipped.
    const steps = 16
    for (let i = 1; i <= steps; i++) {
      const candidate = (searchMax * i) / steps
      if (clears(candidate)) {
        bracketLo = (searchMax * (i - 1)) / steps
        bracketHi = candidate
        break
      }
    }
    if (bracketHi === null && searchMax < 100) {
      for (let i = 1; i <= steps; i++) {
        const candidate = searchMax + ((100 - searchMax) * i) / steps
        if (clears(candidate)) {
          bracketLo = searchMax + ((100 - searchMax) * (i - 1)) / steps
          bracketHi = candidate
          break
        }
      }
    }
  }
  if (bracketHi !== null) {
    let lo = bracketLo, hi = bracketHi
    for (let i = 0; i < 30 && hi - lo > 0.005; i++) { const m = (lo + hi) / 2; if (clears(m)) hi = m; else lo = m }
    minimumStandOffM = hi
  }
  return { minimumStandOffM, maximumStandOffM, feasible: minimumStandOffM !== null && maximumStandOffM !== null && minimumStandOffM <= maximumStandOffM }
}
