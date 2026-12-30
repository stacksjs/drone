import type { SensorVector } from '../sensors/types'
import type { VehicleControllerContext, VehicleMissionTask } from '../vehicles/types'
import { vehicleReference } from '../vehicles/measurements'
import { planColumnRoute } from '../navigation/planner'

/** Where a carrier is and where it is going next, as its own estimator and mission report it. */
export interface CarrierReport {
  version: 1
  evidence: 'modeled-carrier-report-v1'
  carrierId: string
  /** Boot and estimator resets. A new value starts a new sequence. */
  reference: string
  sequence: number
  capturedAtMs: number
  positionM: SensorVector
  velocityMps: SensorVector
  /** The end of the leg it is flying, or its own position when it has none. */
  targetM: SensorVector
  /** One standard deviation of the horizontal position. */
  positionSigmaM: number
  /** Its mission ended on the ground, so it stays where it is. */
  finished: boolean
}
export interface CarrierTrafficOptions {
  ownId: string
  otherId: string
  /** Horizontal distance that must stay between the two carriers. */
  protectedM: number
  /** A report older than this says nothing about where the other carrier is going. */
  maximumAgeMs?: number
  /** The way must stay clear this long before the held carrier continues. */
  clearForMs?: number
  /** After this long on hold the carrier leaves for its declared alternate landing. */
  holdLimitMs?: number
  /** Deceleration the held carrier is sure to reach. */
  brakingMps2?: number
}
export interface WayRoundOptions {
  /** How long the other carrier must have reported standing still. */
  stillForMs: number
  /** Room kept beyond the distance the rule itself requires. */
  marginM: number
  /** Waypoints stay within this distance of the origin. */
  areaRadiusM: number
}
export type CarrierTrafficState = 'clear' | 'conflict' | 'unknown' | 'leaving'
export interface OwnCarrierState { nowMs: number, positionM: SensorVector, velocityMps: SensorVector, targetM: SensorVector, positionSigmaM: number, missionState: string, enRoute: boolean, /** Still on the ground, where waiting is always possible. */ grounded?: boolean }

const finite = (v: unknown, limit: number): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= limit
const vector = (v: unknown, limit: number): v is SensorVector => Array.isArray(v) && v.length === 3 && [0, 1, 2].every(i => finite(v[i], limit))
type Point = readonly [number, number]
const flat = (v: SensorVector): Point => [v[0], v[1]]

function pointToSegment(p: Point, a: Point, b: Point) {
  const dx = b[0] - a[0], dy = b[1] - a[1], length2 = dx * dx + dy * dy
  const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2))
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
}
/** Least horizontal distance between two straight legs. */
export function legDistanceM(a: Point, b: Point, c: Point, d: Point) {
  const side = (p: Point, q: Point, r: Point) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]))
  if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return 0
  return Math.min(pointToSegment(a, c, d), pointToSegment(b, c, d), pointToSegment(c, a, b), pointToSegment(d, a, b))
}

/**
 * Right-of-way rule for the carrier that must yield. It compares the leg it is about to fly with the leg the other
 * carrier reports, and holds while they come too close. It needs no speed or timing guess, so it holds early.
 *
 * A flying carrier already inside the other's path keeps going, because stopping there is worse. One on the ground
 * waits. Height is ignored.
 */
export function createCarrierTraffic(input: CarrierTrafficOptions) {
  const o = { maximumAgeMs: 500, clearForMs: 1000, holdLimitMs: 25000, brakingMps2: 1, ...input }
  if (!o.ownId || !o.otherId || o.ownId === o.otherId || !(o.protectedM >= 0.5 && o.protectedM <= 100) || ![o.maximumAgeMs, o.clearForMs, o.holdLimitMs].every(n => Number.isSafeInteger(n) && n >= 100 && n <= 120000) || !(o.brakingMps2 >= 0.1 && o.brakingMps2 <= 10)) throw new RangeError('Invalid carrier traffic options')
  let report: CarrierReport | null = null, clearSinceMs: number | null = null, holdSinceMs: number | null = null, pauseRequestedAtMs: number | null = null, lastNow = -Infinity, diverted = false
  let state: CarrierTrafficState = 'unknown'
  let still: { sinceMs: number, positionM: SensorVector } | null = null
  const events: { atMs: number, state: CarrierTrafficState, action: 'pause' | 'resume' | 'abort' | null, distanceM: number | null, requiredM: number | null }[] = []

  /** Keeps only a newer, well-formed report from the declared other carrier. */
  function ingest(value: unknown, nowMs: number): boolean {
    if (!Number.isFinite(nowMs) || nowMs < 0) return false
    const r = value as CarrierReport
    if (!r || typeof r !== 'object' || r.version !== 1 || r.evidence !== 'modeled-carrier-report-v1' || r.carrierId !== o.otherId || typeof r.reference !== 'string' || !r.reference || r.reference.length > 120
      || !Number.isSafeInteger(r.sequence) || r.sequence < 1 || !Number.isSafeInteger(r.capturedAtMs) || r.capturedAtMs < 0 || r.capturedAtMs > nowMs || typeof r.finished !== 'boolean'
      || !vector(r.positionM, 1e5) || !vector(r.velocityMps, 100) || !vector(r.targetM, 1e5) || !finite(r.positionSigmaM, 100) || r.positionSigmaM < 0) return false
    if (report && (r.capturedAtMs <= report.capturedAtMs || r.reference === report.reference && r.sequence <= report.sequence)) return false
    const standing = r.finished || Math.hypot(r.velocityMps[0], r.velocityMps[1]) <= .1 && Math.hypot(r.targetM[0] - r.positionM[0], r.targetM[1] - r.positionM[1]) <= .3
    const continues = still && report && r.reference === report.reference && r.capturedAtMs - report.capturedAtMs <= o.maximumAgeMs && Math.hypot(r.positionM[0] - still.positionM[0], r.positionM[1] - still.positionM[1]) <= .3
    still = !standing ? null : continues ? still : { sinceMs: r.capturedAtMs, positionM: [...r.positionM] }
    report = structuredClone(r)
    return true
  }

  function assess(own: OwnCarrierState) {
    if (!report) return { state: 'unknown' as const, distanceM: null, requiredM: null }
    const ageS = Math.max(0, (own.nowMs - report.capturedAtMs) / 1000), a = flat(own.positionM), b = flat(own.targetM), c = flat(report.positionM), d = report.finished ? c : flat(report.targetM)
    const speed = Math.hypot(own.velocityMps[0], own.velocityMps[1]), stoppingM = speed * speed / (2 * o.brakingMps2)
    // How far the other carrier may be from its reported place by now, unless it is parked.
    const movedM = report.finished ? 0 : Math.hypot(report.velocityMps[0], report.velocityMps[1]) * ageS
    const requiredM = o.protectedM + 3 * Math.hypot(own.positionSigmaM, report.positionSigmaM) + movedM
    const inside = !own.grounded && pointToSegment(a, c, d) - stoppingM < requiredM
    const targetClear = pointToSegment(b, c, d) >= requiredM
    const distanceM = legDistanceM(a, b, c, d)
    if (!report.finished && own.nowMs - report.capturedAtMs > o.maximumAgeMs) {
      return { state: 'unknown' as const, distanceM, requiredM, targetClear }
    }
    if (distanceM >= requiredM) return { state: 'clear' as const, distanceM, requiredM, targetClear }
    return { state: inside ? 'leaving' as const : 'conflict' as const, distanceM, requiredM, targetClear }
  }

  /** Asked once per control step. Returns the action its own mission should take, if any. */
  function decide(own: OwnCarrierState): 'pause' | 'resume' | 'abort' | undefined {
    if (!Number.isFinite(own.nowMs) || own.nowMs <= lastNow || !vector(own.positionM, 1e5) || !vector(own.velocityMps, 100) || !vector(own.targetM, 1e5) || !finite(own.positionSigmaM, 100) || own.positionSigmaM < 0) throw new RangeError('Invalid own carrier state')
    lastNow = own.nowMs
    if (diverted || !own.enRoute) { holdSinceMs = null; pauseRequestedAtMs = null; clearSinceMs = null; return undefined }
    if (own.missionState === 'paused') pauseRequestedAtMs = null
    const pendingPause = pauseRequestedAtMs !== null && own.nowMs - pauseRequestedAtMs <= 100
    const held = holdSinceMs !== null && own.missionState === 'paused'
    if (!held && !pendingPause) { holdSinceMs = null; pauseRequestedAtMs = null }
    const found = assess(own)
    let action: 'pause' | 'resume' | 'abort' | undefined
    if (found.state !== 'clear') clearSinceMs = null
    else clearSinceMs ??= own.nowMs
    if (own.missionState === 'running' && (found.state === 'conflict' || found.state === 'unknown')) { action = 'pause'; holdSinceMs ??= own.nowMs; pauseRequestedAtMs = own.nowMs }
    else if (held && found.state === 'leaving' && found.targetClear) { action = 'resume'; holdSinceMs = null }
    // A path that is already clear is about to be flown, so the limit does not end the hold in that last moment.
    else if (held && clearSinceMs === null && own.nowMs - holdSinceMs! >= o.holdLimitMs) { action = 'abort'; diverted = true }
    // Only a hold this rule started. It never resumes an operator's pause.
    else if (held && clearSinceMs !== null && own.nowMs - clearSinceMs >= o.clearForMs) { action = 'resume'; holdSinceMs = null }
    if (found.state !== state || action) {
      state = found.state
      if (events.length < 64) events.push({ atMs: own.nowMs, state, action: action ?? null, distanceM: found.distanceM, requiredM: found.requiredM })
    }
    return action
  }
  /**
   * A way round a carrier that stands still in the path of one this rule holds. It visits each stop in turn, and each
   * returned leg ends at its stop. Null while the other may still move on, or when no way round leaves enough room.
   */
  function wayRound(own: OwnCarrierState, stopsM: readonly SensorVector[], options: WayRoundOptions): SensorVector[][] | null {
    if (!own || !Number.isFinite(own.nowMs) || !vector(own.positionM, 1e5) || !vector(own.velocityMps, 100) || !vector(own.targetM, 1e5) || !finite(own.positionSigmaM, 100) || own.positionSigmaM < 0) throw new RangeError('Invalid own carrier state')
    const { stillForMs, marginM, areaRadiusM } = options
    if (!stopsM.length || stopsM.length > 4 || !stopsM.every(stop => vector(stop, 1e5)) || !Number.isSafeInteger(stillForMs) || stillForMs < o.maximumAgeMs || stillForMs > 120000 || !(marginM >= 0 && marginM <= 10) || !(areaRadiusM >= 1 && areaRadiusM <= 1000)) throw new RangeError('Invalid way round request')
    if (!report || (!report.finished && own.nowMs - report.capturedAtMs > o.maximumAgeMs) || !still || holdSinceMs === null || own.missionState !== 'paused' || state !== 'conflict' || own.nowMs - still.sinceMs < stillForMs) return null
    const { requiredM } = assess(own), columns = [{ northM: report.positionM[0], eastM: report.positionM[1], radiusM: requiredM! }]
    const legs: SensorVector[][] = []
    let from: SensorVector = own.positionM
    for (const stop of stopsM) {
      const startM: SensorVector = [from[0], from[1], stop[2]]
      // A carrier that stopped in the air can hold inside the margin. Its first leg then never gets closer than it is.
      // Every waypoint is a full stop, so a wider turn with fewer of them is quicker.
      const route = planColumnRoute({ columns, startM, goalM: stop, marginM, startMarginM: from === own.positionM && !own.grounded ? 0 : marginM, within: p => Math.hypot(p[0], p[1]) <= areaRadiusM, ringScales: [1, 1.25, 1.5, 2], stopCostM: 2 })
      if (!route) return null
      legs.push(route.slice(1)); from = stop
    }
    return legs
  }
  return { ingest, decide, wayRound, snapshot: () => structuredClone({ state, diverted, holdSinceMs, report, events }) }
}

/** Waypoints flown one after the other, each with the same alternate landing. The last one leads to `next`. */
export function waypointChain(id: string, pointsM: readonly SensorVector[], limits: { acceptanceM: number, maxArrivalSpeedMps: number, settleMs: number, timeoutMs: number }, next: string, onFailure: string): VehicleMissionTask[] {
  return pointsM.map((positionM, i) => ({ id: `${id}-${i + 1}`, kind: 'waypoint', positionM: [...positionM] as SensorVector, ...limits, next: i + 1 < pointsM.length ? `${id}-${i + 2}` : next, onFailure }))
}

/** What the carrier itself knows, from its own estimate and mission. Null without a position. */
export function ownCarrierState(c: VehicleControllerContext): OwnCarrierState | null {
  const p = c.estimate.localPosition
  if (!p || !c.estimate.health.localPosition || c.estimate.nowMs !== c.nowMs
    || !Array.isArray(p.positionM) || p.positionM.length !== 3 || !p.positionM.every(Number.isFinite)
    || !Array.isArray(p.velocityMps) || p.velocityMps.length !== 3 || !p.velocityMps.every(Number.isFinite)
    || !Array.isArray(p.covarianceBlocks) || p.covarianceBlocks.length < 2
    || !Number.isFinite(p.covarianceBlocks[0]!.positionM2) || p.covarianceBlocks[0]!.positionM2 < 0
    || !Number.isFinite(p.covarianceBlocks[1]!.positionM2) || p.covarianceBlocks[1]!.positionM2 < 0) return null
  const positionM = [...p.positionM] as SensorVector
  return { nowMs: c.nowMs, positionM, velocityMps: [...p.velocityMps] as SensorVector, targetM: c.mission.targetM ? [...c.mission.targetM] : positionM,
    positionSigmaM: Math.sqrt(Math.max(0, p.covarianceBlocks[0]!.positionM2, p.covarianceBlocks[1]!.positionM2)), missionState: c.mission.state, enRoute: c.mission.taskKind === 'waypoint' }
}

/** Modeled one-way link that carries one carrier's own reports to the other, with a fixed delay and no repeats. */
export function createCarrierReportLink(options: { carrierId: string, everyMs: number, delayMs: number }) {
  if (!options || typeof options !== 'object' || typeof options.carrierId !== 'string' || options.carrierId.length === 0
    || !Number.isSafeInteger(options.everyMs) || options.everyMs < 1
    || !Number.isSafeInteger(options.delayMs) || options.delayMs < 0) {
    throw new RangeError('Invalid carrier report link options')
  }
  const cfg = { carrierId: options.carrierId, everyMs: options.everyMs, delayMs: options.delayMs }
  const queue: { deliverAtMs: number, report: CarrierReport }[] = []
  let latest: { own: OwnCarrierState, reference: string } | null = null, sequence = 0, nextMs = 0, sent = 0, lost = 0
  return {
    /** Takes the sender's latest estimate, and returns it for its own use. */
    observe(c: VehicleControllerContext) {
      const own = ownCarrierState(c)
      if (own) latest = { own, reference: vehicleReference(c.estimate) }
      return own
    },
    /** Sends when due. A carrier that finished keeps saying where it is parked. A dead one says nothing. */
    send(nowMs: number, sender: { hostAvailable: boolean, mission: { state: string } } | null, drop = false) {
      const finished = sender?.mission.state === 'completed'
      if (!latest || nowMs < nextMs || !finished && !(sender?.hostAvailable && ['running', 'paused'].includes(sender.mission.state))) return
      nextMs = nowMs + cfg.everyMs; sent++
      const { own, reference } = latest
      const report: CarrierReport = { version: 1, evidence: 'modeled-carrier-report-v1', carrierId: cfg.carrierId, reference, sequence: ++sequence, capturedAtMs: finished ? nowMs : own.nowMs, positionM: own.positionM, velocityMps: finished ? [0, 0, 0] : own.velocityMps, targetM: finished ? own.positionM : own.targetM, positionSigmaM: own.positionSigmaM, finished }
      if (drop) lost++
      else queue.push({ deliverAtMs: nowMs + cfg.delayMs, report })
    },
    deliver(nowMs: number, traffic: { ingest: (value: unknown, nowMs: number) => boolean }) { while (queue[0] && queue[0].deliverAtMs <= nowMs) traffic.ingest(queue.shift()!.report, nowMs) },
    counts: () => ({ sent, lost }),
  }
}
