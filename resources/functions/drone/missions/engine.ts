import { types as nodeTypes } from 'node:util'
import type { AuthorityState } from '../authority/supervisor'
import { authorityStates } from '../authority/supervisor'
import type { EstimatorSnapshot } from '../estimation/estimator'
import type { SensorVector } from '../sensors/types'
import type { GeodeticOrigin } from '../estimation/frames'
import { validVector } from '../controls/model'
import type { DistanceModel, MissionPlan, MissionTask, ReadinessMissionPlan, ReadinessMissionTask, TaskMotionMissionPlan } from './plan'
import { distanceModels, missionDistance, validateMission, validateReadinessMission, validateTaskMotionMission } from './plan'
import { utf8ByteLength } from '../shared/utf8'

/** `return` skips the remaining route and enters the plan's only return task. */
export type MissionAction = 'start' | 'pause' | 'resume' | 'abort' | 'recover' | 'return'
const missionActions: readonly unknown[] = ['start', 'pause', 'resume', 'abort', 'recover', 'return']
export type MissionState = 'ready' | 'running' | 'paused' | 'completed' | 'aborted' | 'blocked'
export interface MissionObservation {
  kind: 'simulation'
  nowMs: number
  reference: string
  origin: GeodeticOrigin
  healthy: boolean
  positionM: SensorVector
  velocityMps: SensorVector
  authority: AuthorityState
  batteryPercent: number
  onGround: boolean
}
export interface MissionSnapshot {
  version: 1
  evidence: 'owned-mission-simulation'
  physicalFlightEnabled: false
  state: MissionState
  taskId: string
  targetM: SensorVector | null
  payload: { taskId: string, channel: 'camera-still' } | null
  reason: string
  elapsedMs: number
}
export interface MissionTraceRow { observation: MissionObservation, action: MissionAction | null, result: MissionSnapshot }
export interface MissionTrace { version: 1, evidence: 'owned-mission-simulation', plan: MissionPlan, rows: MissionTraceRow[] }
export const missionLimits = Object.freeze({ rows: 6001, bytes: 8 * 1024 * 1024, schedulerGapMs: 40, acceptanceM: 0.2, settleMs: 500 })
const sameOrigin = (a: GeodeticOrigin | null, b: GeodeticOrigin) => a !== null && a?.latitudeDeg === b.latitudeDeg && a?.longitudeDeg === b.longitudeDeg && a?.ellipsoidHeightM === b.ellipsoidHeightM
const missingVector = (v: unknown): boolean => v === null || (Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isNaN(n)))
const missingOrigin = (o: unknown): boolean => o === null || (!!o && typeof o === 'object' && exactKeys(o, ['latitudeDeg', 'longitudeDeg', 'ellipsoidHeightM'])
  && ['latitudeDeg', 'longitudeDeg', 'ellipsoidHeightM'].every(k => { const v = (o as Record<string, unknown>)[k]; return v === null || (typeof v === 'number' && Number.isNaN(v)) }))
const exactKeys = (o: object, fields: string[]) => Object.keys(o).length === fields.length && Object.keys(o).every(k => fields.includes(k))
const active = (s: MissionState) => s === 'running' || s === 'paused'
/** Normalize the actual estimator contract. No plant position is supplied to the mission policy. */
export function observeMission(input: { estimate: EstimatorSnapshot, authority: AuthorityState, batteryPercent: number, onGround: boolean }, altitudeDatum: 'WGS84_ELLIPSOID' | 'LOCAL_WATER_SURFACE' = 'WGS84_ELLIPSOID'): MissionObservation {
  const e = input.estimate
  const p = e.localPosition
  const a = e.attitude
  const fresh = (at: number | null | undefined, limit: number) => at !== null && at !== undefined && Number.isFinite(at) && at <= e.nowMs && e.nowMs - at <= limit
  return {
    kind: 'simulation', nowMs: e.nowMs, reference: `${e.bootId}:${e.resets.attitude},${e.resets.position},${e.resets.boot},${e.resets.manual},${e.resets.clock}`,
    origin: p?.origin ? { latitudeDeg: p.origin.latitudeDeg, longitudeDeg: p.origin.longitudeDeg, ellipsoidHeightM: p.origin.ellipsoidHeightM } : { latitudeDeg: NaN, longitudeDeg: NaN, ellipsoidHeightM: NaN },
    healthy: e.evidence === 'fixture' && e.physicalFlightEnabled === false && e.health.tilt && e.health.localPosition && !!a && a.reference === 'GRAVITY_ALIGNED_RELATIVE_YAW' && p?.frame === 'LOCAL_NED' && p.altitudeDatum === altitudeDatum && fresh(a.capturedAtMs, 60) && fresh(p.capturedAtMs, 200) && fresh(p.predictedToMs, 40),
    positionM: p ? [...p.positionM] as SensorVector : [NaN, NaN, NaN], velocityMps: p ? [...p.velocityMps] as SensorVector : [NaN, NaN, NaN], authority: input.authority, batteryPercent: input.batteryPercent, onGround: input.onGround,
  }
}
type PolicyRate = { kind: 'global' } | { kind: 'task', speedMps: number }
type PolicyTask = (MissionTask | ReadinessMissionTask) & { rate: PolicyRate }
type PolicyPlan = Omit<MissionPlan, 'version' | 'tasks'> & { tasks: PolicyTask[], taskMap: ReadonlyMap<string, PolicyTask> }
function makePolicyPlan(plan: Omit<MissionPlan, 'version' | 'tasks'>, tasks: PolicyTask[]): PolicyPlan {
  return { ...plan, tasks, taskMap: new Map(tasks.map(t => [t.id, t])) }
}
function globalPolicy(plan: MissionPlan | ReadinessMissionPlan): PolicyPlan {
  return makePolicyPlan(plan, plan.tasks.map((t): PolicyTask => ({ ...t, rate: { kind: 'global' } })))
}
function taskMotionPolicy(plan: TaskMotionMissionPlan): PolicyPlan {
  return makePolicyPlan(plan, plan.tasks.map((t): PolicyTask => ({ ...t, rate: t.kind === 'abort' || t.kind === 'payload' || t.kind === 'branch' ? { kind: 'global' } : { kind: 'task', speedMps: t.speedMps } })))
}
type PolicyReason = ReadinessMissionReason | 'operator-pause' | 'operator-resume' | 'operator-return' | 'checkpoint-recovered-awaiting-resume'
interface PolicyState { state: MissionState, taskId: string, lastNow: number | null, startedAt: number | null, taskEnteredAt: number | null, reference: string | null, taskElapsedMs: number, settledMs: number, holdM: SensorVector | null, targetM: SensorVector | null, payload: MissionSnapshot['payload'], reason: PolicyReason }
function initialPolicy(plan: PolicyPlan): PolicyState { return { state: 'ready', taskId: plan.start, lastNow: null, startedAt: null, taskEnteredAt: null, reference: null, taskElapsedMs: 0, settledMs: 0, holdM: null, targetM: null, payload: null, reason: 'awaiting-operator-start' } }
function blockedPolicy(s: PolicyState, reason: PolicyReason): PolicyState { return { ...s, state: 'blocked', reason, targetM: null, payload: null } }
function policyContains(plan: PolicyPlan, p: SensorVector) {
  return Math.hypot(p[0], p[1]) <= plan.fence.radiusM && p[2] >= plan.fence.minDownM && p[2] <= 0
}
function policyTarget(plan: PolicyPlan, task: PolicyTask): SensorVector | null { return task.kind === 'return' ? [...plan.rallyM] : 'positionM' in task ? [...task.positionM] : null }
/** One pure finite transition; wrappers own validation, capacity and versioned projection. */
function transitionPolicy(plan: PolicyPlan, worstCaseMs: number, previous: PolicyState, o: MissionObservation, action: MissionAction | undefined, readiness: ReadinessMissionWire, model?: DistanceModel): PolicyState {
  let { state, taskId, lastNow, startedAt, taskEnteredAt, reference, taskElapsedMs, settledMs, reason } = previous
  let holdM: SensorVector | null = previous.holdM ? [previous.holdM[0], previous.holdM[1], previous.holdM[2]] : null
  let targetM: SensorVector | null = previous.targetM ? [previous.targetM[0], previous.targetM[1], previous.targetM[2]] : null
  let payload: MissionSnapshot['payload'] = null
  const tasks = plan.taskMap
  function block(why: PolicyReason) { state = 'blocked'; reason = why; targetM = null; payload = null }
  function advance(next: string) { taskId = next; taskElapsedMs = 0; settledMs = 0; taskEnteredAt = o.nowMs; reason = 'task-entered' }
  const dt = lastNow === null ? 0 : o.nowMs - lastNow
  const previousState = state
  lastNow = o.nowMs; payload = null
  if (active(state)) {
    if (dt > missionLimits.schedulerGapMs && action !== 'recover') block('mission-schedule-gap')
    else if (reference !== o.reference) block('estimator-reference-changed')
    else if (!o.healthy || !validVector(o.positionM) || !validVector(o.velocityMps)) block('estimator-loss')
    else if (!policyContains(plan, o.positionM)) block('mission-fence-breach')
    else if (o.authority !== 'autonomous') block('authority-revoked')
    else if (o.batteryPercent <= plan.power.reservePercent) block('mission-battery-reserve')
    else if (o.nowMs - startedAt! > worstCaseMs || plan.power.hoverW * (o.nowMs - startedAt!) / 3600000 > plan.power.availableWh * (1 - plan.power.reservePercent / 100)) block('mission-endurance-exhausted')
  }
  if (action === 'abort' && (active(state) || state === 'ready')) { state = 'aborted'; reason = 'operator-abort'; targetM = null }
  else if (action === 'start' && state === 'ready') {
    const takeoff = policyTarget(plan, tasks.get(taskId)!)!
    const neededPercent = plan.power.reservePercent + 100 * plan.power.hoverW * worstCaseMs / 3600000 / plan.power.availableWh
    if (!o.healthy || !validVector(o.positionM) || !validVector(o.velocityMps) || o.authority !== 'autonomous' || !o.onGround || !policyContains(plan, o.positionM) || Math.hypot(o.positionM[0] - takeoff[0], o.positionM[1] - takeoff[1]) > missionLimits.acceptanceM || Math.abs(o.positionM[2]) > 0.2 || o.batteryPercent < neededPercent) block('mission-start-interlocks')
    else { state = 'running'; startedAt = o.nowMs; taskEnteredAt = o.nowMs; reference = o.reference; holdM = [...o.positionM]; targetM = [...o.positionM]; reason = 'operator-start' }
  }
  else if ((action === 'pause' && state === 'running') || (action === 'recover' && active(state))) { state = 'paused'; holdM = validVector(o.positionM) ? [...o.positionM] : holdM; settledMs = 0; reason = action === 'recover' ? 'checkpoint-recovered-awaiting-resume' : 'operator-pause' }
  else if (action === 'resume' && state === 'paused') { state = 'running'; settledMs = 0; reason = 'operator-resume' }
  else if (action === 'return' && active(state)) {
    // A vehicle that is already returning or landing continues.
    if (!['return', 'land'].includes(tasks.get(taskId)!.kind)) advance(plan.tasks.find(t => t.kind === 'return')!.id)
    state = 'running'; reason = 'operator-return'
  }
  if (state === 'paused') targetM = holdM ? [...holdM] : null
  if (state === 'running') {
    const t = tasks.get(taskId)!
    const executionDt = previousState === 'ready' || previousState === 'paused' ? 0 : dt
    taskElapsedMs += executionDt
    if ('timeoutMs' in t && taskElapsedMs >= t.timeoutMs) block('task-timeout')
    else if (t.kind === 'readiness-loiter' && readiness === 'invalid') block('invalid-readiness-release')
    else if (t.kind === 'abort') { state = 'aborted'; targetM = null; reason = 'mission-abort-task' }
    else if (t.kind === 'branch') { advance(o.batteryPercent >= t.batteryAtLeast ? t.then : t.otherwise); reason = 'battery-branch' }
    else if (t.kind === 'payload') { payload = { taskId: t.id, channel: t.channel }; advance(t.next); reason = 'simulated-payload-trigger' }
    else if (!validVector(o.positionM) || !validVector(o.velocityMps)) block('estimator-loss')
    else {
      const goal = policyTarget(plan, t)!
      const previous = targetM ?? o.positionM
      const delta = goal.map((n, i) => n - previous[i]!)
      const distance = model ? missionDistance(delta, model) : Math.hypot(...delta)
      const rate = t.rate.kind === 'task' ? t.rate.speedMps : (plan.speedMps ?? 0.6)
      const scale = distance === 0 ? 1 : Math.min(1, rate * executionDt / 1000 / distance)
      targetM = goal.map((n, i) => previous[i]! + (n - previous[i]!) * scale) as SensorVector
      const reached = Math.hypot(...o.positionM.map((n, i) => n - goal[i]!)) <= missionLimits.acceptanceM && Math.hypot(...o.velocityMps) < 0.3 && (t.kind !== 'land' || o.onGround)
      settledMs = reached ? settledMs + executionDt : 0
      if (settledMs >= (t.kind === 'loiter' || t.kind === 'readiness-loiter' ? t.durationMs : missionLimits.settleMs) && (t.kind !== 'readiness-loiter' || readiness !== null && readiness !== 'invalid' && readiness.ready && readiness.planId === plan.id && readiness.runStartedAtMs === startedAt && readiness.taskId === taskId && readiness.taskEnteredAtMs === taskEnteredAt && readiness.sourceId === t.sourceId && readiness.reference === reference && readiness.observedAtMs === o.nowMs)) {
        holdM = [...goal]
        if (t.kind === 'land') { state = 'completed'; targetM = null; reason = 'landed' }
        else advance(t.next!)
      }
    }
  }

  return { state, taskId, lastNow, startedAt, taskEnteredAt, reference, taskElapsedMs, settledMs, holdM, targetM, payload, reason }
}
function legacySnapshot(s: PolicyState): MissionSnapshot { return { version: 1, evidence: 'owned-mission-simulation', physicalFlightEnabled: false, state: s.state, taskId: s.taskId, targetM: s.targetM ? [...s.targetM] : null, payload: s.payload ? { ...s.payload } : null, reason: s.reason, elapsedMs: s.startedAt === null || s.lastNow === null ? 0 : s.lastNow - s.startedAt } }
/** Pure simulation policy. Authority owns arming, leases, output gating and revocation. */
export function createMissionEngine(input: unknown, model: DistanceModel = 'scaled') {
  if (!distanceModels.includes(model)) throw new TypeError('Invalid mission distance model')
  const { plan, worstCaseMs } = validateMission(input)
  const policy = globalPolicy(plan)
  let current = initialPolicy(policy)
  const rows: MissionTraceRow[] = []
  function snapshot(): MissionSnapshot { return legacySnapshot(current) }
  return {
    snapshot,
    trace(): MissionTrace { return structuredClone({ version: 1, evidence: 'owned-mission-simulation', plan, rows }) },
    step(observation: MissionObservation, action?: MissionAction): MissionSnapshot {
      if (rows.length >= missionLimits.rows) { current = blockedPolicy(current, 'mission-trace-capacity'); throw new RangeError('Mission trace capacity exhausted') }
      // Refusing leaves the flight running. Several return tasks would be ambiguous.
      if (action === 'return' && plan.tasks.filter(t => t.kind === 'return').length !== 1) throw new TypeError('This plan has no single return task')
      const o = structuredClone(observation)
      const missingEstimate = o && o.healthy === false && missingVector(o.positionM) && missingVector(o.velocityMps)
        && (missingOrigin(o.origin) || (!!o.origin && typeof o.origin === 'object' && exactKeys(o.origin, ['latitudeDeg', 'longitudeDeg', 'ellipsoidHeightM']) && sameOrigin(o.origin, plan.origin)))
      const validPosition = missingEstimate || (o && !!o.origin && typeof o.origin === 'object' && exactKeys(o.origin, ['latitudeDeg', 'longitudeDeg', 'ellipsoidHeightM']) && sameOrigin(o.origin, plan.origin) && validVector(o.positionM) && validVector(o.velocityMps))
      if (!o || !exactKeys(o, ['kind', 'nowMs', 'reference', 'origin', 'healthy', 'positionM', 'velocityMps', 'authority', 'batteryPercent', 'onGround']) || o.kind !== 'simulation' || !Number.isSafeInteger(o.nowMs) || o.nowMs < 0 || (current.lastNow !== null && o.nowMs <= current.lastNow) || typeof o.reference !== 'string' || o.reference.length > 120 || !/^[1-9][0-9]{0,19}:[0-9]+,[0-9]+,[0-9]+,[0-9]+,[0-9]+$/.test(o.reference)
        || !validPosition || typeof o.healthy !== 'boolean' || typeof o.onGround !== 'boolean' || !authorityStates.includes(o.authority) || !Number.isFinite(o.batteryPercent) || o.batteryPercent < 0 || o.batteryPercent > 100
        || (action !== undefined && !missionActions.includes(action))) { current = blockedPolicy(current, 'invalid-observation-or-clock'); throw new TypeError('Invalid mission observation or clock') }
      current = transitionPolicy(policy, worstCaseMs, current, o, action, null, model)
      const result = snapshot()
      rows.push({ observation: o, action: action ?? null, result: snapshot() })
      return result
    },
  }
}
export type MissionEngine = ReturnType<typeof createMissionEngine>
export function deepEqualJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    const bb = b as unknown[]
    return a.length === bb.length && a.every((v, i) => deepEqualJson(v, bb[i]))
  }
  const ao = a as Record<string, unknown>, bo = b as Record<string, unknown>
  const ak = Object.keys(ao), bk = Object.keys(bo)
  return ak.length === bk.length && ak.every(k => Object.hasOwn(bo, k) && deepEqualJson(ao[k], bo[k]))
}

/** Recompute all decisions, including payload identities and branch choices. Never opens a transport. */
export function replayMission(trace: MissionTrace, models: readonly DistanceModel[] = distanceModels): MissionEngine {
  if (!trace || trace.version !== 1 || trace.evidence !== 'owned-mission-simulation' || !Array.isArray(trace.rows) || trace.rows.length > missionLimits.rows) throw new TypeError('Invalid mission trace')
  // Eliminate a candidate permanently on its first differing decision.
  let engines = distanceModels.filter(model => models.includes(model)).map(model => createMissionEngine(trace.plan, model))
  if (!engines.length) throw new TypeError('Invalid mission distance model')
  for (const row of trace.rows) {
    if (!row || (row.action !== null && !missionActions.includes(row.action))) throw new TypeError('Invalid mission trace row')
    engines = engines.filter(engine => deepEqualJson(engine.step(row.observation, row.action ?? undefined), row.result))
    if (!engines.length) throw new TypeError('Mission trace decision mismatch')
  }
  return engines[0]!
}
export function parseMissionTrace(text: string): MissionTrace {
  if (utf8ByteLength(text) > missionLimits.bytes) throw new RangeError('Mission trace exceeds 8 MiB')
  let trace: MissionTrace
  try { trace = JSON.parse(text) }
  catch { throw new TypeError('Invalid mission trace JSON') }
  return replayMission(trace).trace()
}
/** Extract an exact active decision prefix after verifying the entire source recording. */
export function checkpointMission(trace: MissionTrace, atMs: number): MissionTrace {
  const verified = replayMission(trace).trace()
  if (!Number.isSafeInteger(atMs) || atMs < 0 || !verified.rows.some(row => row.observation.nowMs === atMs)) throw new RangeError('Checkpoint epoch must match a recorded observation')
  verified.rows = verified.rows.filter(row => row.observation.nowMs <= atMs)
  if (!active(replayMission(verified).snapshot().state)) throw new TypeError('Mission checkpoint is not resumable')
  return verified
}
/** Recovery verifies a prefix and requires a new operator resume on a fresh compatible observation. */
export function recoverMission(trace: MissionTrace, observation: MissionObservation): MissionEngine {
  const engine = replayMission(trace)
  if (!['running', 'paused'].includes(engine.snapshot().state)) throw new TypeError('Mission checkpoint is not resumable')
  const result = engine.step(observation, 'recover')
  if (result.state !== 'paused') throw new TypeError('Mission checkpoint reference or authority is no longer valid')
  return engine
}
/** Explicit operator resume. A scheduling outage requires recovery first, then a fresh resume epoch. */
export function resumeMission(trace: MissionTrace, observation: MissionObservation): MissionEngine {
  const engine = replayMission(trace)
  if (engine.snapshot().state !== 'paused') throw new TypeError('Mission resume requires a paused checkpoint')
  const result = engine.step(observation, 'resume')
  const plannedAbort = result.state === 'aborted' && result.reason === 'mission-abort-task'
  if (result.state !== 'running' && !plannedAbort) throw new TypeError(`Mission resume rejected: ${result.reason}`)
  return engine
}

export type ReadinessMissionAction = 'start' | 'abort'
export interface ReadinessMissionObservation { kind: 'simulation', nowMs: number, reference: string, origin: GeodeticOrigin, healthy: boolean, positionM: SensorVector, velocityMps: SensorVector, authority: AuthorityState, batteryPercent: number, onGround: boolean }
export interface ReadinessMissionDeclaration { version: 1, planId: string, runStartedAtMs: number, taskId: string, taskEnteredAtMs: number, sourceId: string, reference: string, observedAtMs: number, ready: boolean }
export type ReadinessMissionWire = null | 'invalid' | ReadinessMissionDeclaration
const readinessReasons = ['awaiting-operator-start', 'operator-start', 'task-entered', 'battery-branch', 'simulated-payload-trigger', 'mission-abort-task', 'landed', 'mission-schedule-gap', 'estimator-reference-changed', 'estimator-loss', 'mission-fence-breach', 'authority-revoked', 'mission-battery-reserve', 'mission-endurance-exhausted', 'invalid-observation-or-clock', 'mission-start-interlocks', 'task-timeout', 'invalid-readiness-release', 'mission-trace-capacity', 'operator-abort'] as const
export type ReadinessMissionReason = typeof readinessReasons[number]
export interface ReadinessMissionSnapshot { version: 3, evidence: 'owned-readiness-mission-simulation', physicalFlightEnabled: false, state: Exclude<MissionState, 'paused'>, taskId: string, targetM: SensorVector | null, payload: MissionSnapshot['payload'], reason: ReadinessMissionReason, elapsedMs: number, runStartedAtMs: number | null, taskEnteredAtMs: number | null }
export interface ReadinessMissionTraceRow { observation: ReadinessMissionObservation, action: ReadinessMissionAction | null, readiness: ReadinessMissionWire, result: ReadinessMissionSnapshot }
export interface ReadinessMissionTrace { version: 3, evidence: 'owned-readiness-mission-simulation', plan: ReadinessMissionPlan, rows: ReadinessMissionTraceRow[] }
function readinessInvalid(): never { throw new TypeError('Invalid readiness mission trace') }
function readinessData(value: unknown, fields: string[], canonical = false): Record<string, unknown> {
  if (!value || typeof value !== 'object' || nodeTypes.isProxy(value) || Object.getPrototypeOf(value) !== Object.prototype) return readinessInvalid()
  const keys = Reflect.ownKeys(value)
  if (keys.length !== fields.length || keys.some((k, i) => typeof k !== 'string' || (canonical ? k !== fields[i] : !fields.includes(k)))) return readinessInvalid()
  const ds = Object.getOwnPropertyDescriptors(value), out: Record<string, unknown> = {}
  for (const key of fields) { const d = ds[key]; if (!d?.enumerable || !Object.hasOwn(d, 'value')) return readinessInvalid(); out[key] = d.value }
  return out
}
function readinessArray(value: unknown, maximum: number): unknown[] {
  if (nodeTypes.isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > maximum || Reflect.ownKeys(value).length !== value.length + 1) return readinessInvalid()
  const ds = Object.getOwnPropertyDescriptors(value), out: unknown[] = []
  for (let i = 0; i < value.length; i++) { const d = ds[i]; if (!d?.enumerable || !Object.hasOwn(d, 'value')) return readinessInvalid(); out.push(d.value) }
  return out
}
function readinessNumber(value: unknown, min = -1e6, max = 1e6): number { if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || JSON.stringify(value).length > 32) return readinessInvalid(); return value }
/** Every epoch of these missions lies within their 45 s horizon. */
function readinessEpoch(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 45000) return readinessInvalid()
  return value
}
function readinessId(value: unknown): string { if (typeof value !== 'string' || value.length > 40 || !/^[a-z][a-z0-9-]{0,39}$/.test(value)) return readinessInvalid(); return value }
function readinessReference(value: unknown): string { if (typeof value !== 'string' || value.length > 120 || !/^[1-9][0-9]{0,19}:[0-9]+,[0-9]+,[0-9]+,[0-9]+,[0-9]+$/.test(value)) return readinessInvalid(); return value }
function readinessBoolean(value: unknown): boolean { if (typeof value !== 'boolean') return readinessInvalid(); return value }
function readinessVector(value: unknown): SensorVector { const a = readinessArray(value, 3); if (a.length !== 3) return readinessInvalid(); return [readinessNumber(a[0]), readinessNumber(a[1]), readinessNumber(a[2])] }
function captureReadinessObservation(value: unknown, canonical = false): ReadinessMissionObservation {
  const d = readinessData(value, ['kind', 'nowMs', 'reference', 'origin', 'healthy', 'positionM', 'velocityMps', 'authority', 'batteryPercent', 'onGround'], canonical)
  if (d.kind !== 'simulation') return readinessInvalid()
  const o = readinessData(d.origin, ['latitudeDeg', 'longitudeDeg', 'ellipsoidHeightM'], canonical)
  const authority = authorityStates.find(s => s === d.authority)
  if (!authority) return readinessInvalid()
  return { kind: 'simulation', nowMs: readinessEpoch(d.nowMs), reference: readinessReference(d.reference), origin: { latitudeDeg: readinessNumber(o.latitudeDeg, -90, 90), longitudeDeg: readinessNumber(o.longitudeDeg, -180, 180), ellipsoidHeightM: readinessNumber(o.ellipsoidHeightM, -500, 10000) }, healthy: readinessBoolean(d.healthy), positionM: readinessVector(d.positionM), velocityMps: readinessVector(d.velocityMps), authority, batteryPercent: readinessNumber(d.batteryPercent, 0, 100), onGround: readinessBoolean(d.onGround) }
}
function captureReadiness(value: unknown, canonical = false): ReadinessMissionWire {
  if (value === null || value === undefined && !canonical) return null
  if (value === 'invalid') return 'invalid'
  try {
    const d = readinessData(value, ['version', 'planId', 'runStartedAtMs', 'taskId', 'taskEnteredAtMs', 'sourceId', 'reference', 'observedAtMs', 'ready'], canonical)
    if (d.version !== 1) return readinessInvalid()
    return { version: 1, planId: readinessId(d.planId), runStartedAtMs: readinessEpoch(d.runStartedAtMs), taskId: readinessId(d.taskId), taskEnteredAtMs: readinessEpoch(d.taskEnteredAtMs), sourceId: readinessId(d.sourceId), reference: readinessReference(d.reference), observedAtMs: readinessEpoch(d.observedAtMs), ready: readinessBoolean(d.ready) }
  }
  catch { if (canonical) return readinessInvalid(); return 'invalid' }
}
const readinessBytes = (value: unknown) => utf8ByteLength(JSON.stringify(value))
interface VersionedMissionConfig<V extends 3 | 4, E extends string, P extends ReadinessMissionPlan | TaskMotionMissionPlan> {
  version: V
  evidence: E
  label: string
  lowerLabel: string
  validatePlan: (input: unknown) => { plan: P, worstCaseMs: number }
  toPolicy: (plan: P) => PolicyPlan
}
type VersionedMissionSnapshot<V extends 3 | 4, E extends string> = {
  version: V
  evidence: E
  physicalFlightEnabled: false
  state: Exclude<MissionState, 'paused'>
  taskId: string
  targetM: SensorVector | null
  payload: MissionSnapshot['payload']
  reason: ReadinessMissionReason
  elapsedMs: number
  runStartedAtMs: number | null
  taskEnteredAtMs: number | null
}
type VersionedMissionTraceRow<V extends 3 | 4, E extends string> = {
  observation: ReadinessMissionObservation
  action: ReadinessMissionAction | null
  readiness: ReadinessMissionWire
  result: VersionedMissionSnapshot<V, E>
}
type VersionedMissionTrace<V extends 3 | 4, E extends string, P> = {
  version: V
  evidence: E
  plan: P
  rows: VersionedMissionTraceRow<V, E>[]
}

function createVersionedMissionHelpers<V extends 3 | 4, E extends string, P extends ReadinessMissionPlan | TaskMotionMissionPlan>(cfg: VersionedMissionConfig<V, E, P>) {
  function failInvalid(): never { throw new TypeError(`Invalid ${cfg.lowerLabel} mission trace`) }
  function makeSnapshot(s: PolicyState): VersionedMissionSnapshot<V, E> {
    const reason = readinessReasons.find(r => r === s.reason)
    if (!reason || s.state === 'paused') return failInvalid()
    return { version: cfg.version, evidence: cfg.evidence, physicalFlightEnabled: false, state: s.state, taskId: s.taskId, targetM: s.targetM ? [...s.targetM] : null, payload: s.payload ? { ...s.payload } : null, reason, elapsedMs: s.startedAt === null || s.lastNow === null ? 0 : s.lastNow - s.startedAt, runStartedAtMs: s.startedAt, taskEnteredAtMs: s.taskEnteredAt }
  }
  function createEngine(input: unknown) {
    const { plan, worstCaseMs } = cfg.validatePlan(input)
    const policy = cfg.toPolicy(plan)
    let current = initialPolicy(policy), poison: TypeError | RangeError | null = null
    const rows: VersionedMissionTraceRow<V, E>[] = []
    let encodedBytes = readinessBytes({ version: cfg.version, evidence: cfg.evidence, plan, rows: [] }) + 1
    function snapshot(): VersionedMissionSnapshot<V, E> { return makeSnapshot(current) }
    function unavailable(kind: 'invalid' | 'capacity'): never {
      poison = kind === 'invalid' ? new TypeError(`Invalid ${cfg.lowerLabel} mission observation or action`) : new RangeError(`${cfg.label} mission trace capacity exhausted`)
      current = blockedPolicy(current, kind === 'invalid' ? 'invalid-observation-or-clock' : 'mission-trace-capacity')
      throw poison
    }
    return {
      snapshot,
      trace(): VersionedMissionTrace<V, E, P> {
        const out: VersionedMissionTrace<V, E, P> = { version: cfg.version, evidence: cfg.evidence, plan: structuredClone(plan), rows: structuredClone(rows) }
        if (readinessBytes(out) + 1 !== encodedBytes || encodedBytes > missionLimits.bytes) throw new RangeError(`${cfg.label} mission trace capacity exhausted`)
        return out
      },
      step(observation: ReadinessMissionObservation, action?: ReadinessMissionAction, readiness?: unknown): VersionedMissionSnapshot<V, E> {
        if (poison) throw poison
        if (rows.length >= missionLimits.rows) return unavailable('capacity')
        let o: ReadinessMissionObservation
        try {
          o = captureReadinessObservation(observation)
          if (current.lastNow !== null && o.nowMs <= current.lastNow || !sameOrigin(o.origin, plan.origin) || action !== undefined && action !== 'start' && action !== 'abort') return unavailable('invalid')
        }
        catch { if (poison) throw poison; return unavailable('invalid') }
        const release = captureReadiness(readiness), next = transitionPolicy(policy, worstCaseMs, current, o, action, release, 'scaled'), result = makeSnapshot(next)
        const row: VersionedMissionTraceRow<V, E> = { observation: o, action: action ?? null, readiness: release, result }
        const rowBytes = readinessBytes(row), addition = rowBytes + (rows.length ? 1 : 0)
        if (rowBytes > 2048 || addition > missionLimits.bytes - encodedBytes) return unavailable('capacity')
        current = next; rows.push(row); encodedBytes += addition
        return makeSnapshot(current)
      },
    }
  }
  function captureSnapshot(value: unknown): VersionedMissionSnapshot<V, E> {
    const d = readinessData(value, ['version', 'evidence', 'physicalFlightEnabled', 'state', 'taskId', 'targetM', 'payload', 'reason', 'elapsedMs', 'runStartedAtMs', 'taskEnteredAtMs'], true)
    if (d.version !== cfg.version || d.evidence !== cfg.evidence || d.physicalFlightEnabled !== false) return failInvalid()
    const state = (['ready', 'running', 'completed', 'aborted', 'blocked'] as const).find(s => s === d.state), reason = readinessReasons.find(r => r === d.reason)
    if (!state || !reason) return failInvalid()
    let payload: VersionedMissionSnapshot<V, E>['payload'] = null
    if (d.payload !== null) { const p = readinessData(d.payload, ['taskId', 'channel'], true); if (p.channel !== 'camera-still') return failInvalid(); payload = { taskId: readinessId(p.taskId), channel: 'camera-still' } }
    return { version: cfg.version, evidence: cfg.evidence, physicalFlightEnabled: false, state, taskId: readinessId(d.taskId), targetM: d.targetM === null ? null : readinessVector(d.targetM), payload, reason, elapsedMs: readinessEpoch(d.elapsedMs), runStartedAtMs: d.runStartedAtMs === null ? null : readinessEpoch(d.runStartedAtMs), taskEnteredAtMs: d.taskEnteredAtMs === null ? null : readinessEpoch(d.taskEnteredAtMs) }
  }
  function replay(input: unknown) {
    let trace: VersionedMissionTrace<V, E, P>
    const limitMessage = `${cfg.label} mission trace exceeds 8 MiB`
    try {
      const d = readinessData(input, ['version', 'evidence', 'plan', 'rows'], true)
      if (d.version !== cfg.version || d.evidence !== cfg.evidence) return failInvalid()
      const plan = cfg.validatePlan(d.plan).plan; readinessOrder(d.plan, plan)
      const rows = readinessArray(d.rows, missionLimits.rows).map((value): VersionedMissionTraceRow<V, E> => {
        const r = readinessData(value, ['observation', 'action', 'readiness', 'result'], true)
        if (r.action !== null && r.action !== 'start' && r.action !== 'abort') return failInvalid()
        return { observation: captureReadinessObservation(r.observation, true), action: r.action, readiness: captureReadiness(r.readiness, true), result: captureSnapshot(r.result) }
      })
      trace = { version: cfg.version, evidence: cfg.evidence, plan, rows }
      if (cfg.version === 4) {
        if (trace.rows.some(r => readinessBytes(r) > 2048)) return failInvalid()
        if (readinessBytes(trace) + 1 > missionLimits.bytes) throw new RangeError(limitMessage)
      }
      else if (trace.rows.some(r => readinessBytes(r) > 2048) || readinessBytes(trace) + 1 > missionLimits.bytes) {
        throw new RangeError(limitMessage)
      }
    }
    catch (error) { if (error instanceof RangeError && error.message === limitMessage) throw error; return failInvalid() }
    const engine = createEngine(trace.plan)
    for (const row of trace.rows) {
      let result: VersionedMissionSnapshot<V, E>
      try { result = engine.step(row.observation, row.action ?? undefined, row.readiness) }
      catch { return failInvalid() }
      if (JSON.stringify(result) !== JSON.stringify(row.result)) throw new TypeError(`${cfg.label} mission trace decision mismatch`)
    }
    return engine
  }
  function parse(text: string): VersionedMissionTrace<V, E, P> {
    if (typeof text !== 'string') return failInvalid()
    if (utf8ByteLength(text) > missionLimits.bytes) throw new RangeError(`${cfg.label} mission trace exceeds 8 MiB`)
    let value: unknown
    try { value = JSON.parse(text) }
    catch { return failInvalid() }
    return replay(value).trace()
  }
  return { createEngine, replay, parse }
}

/** Assert order only after bounded semantic capture; no serialization of untrusted objects. */
function readinessOrder(value: unknown, template: unknown): void {
  if (template === null || typeof template !== 'object') return
  if (Array.isArray(template)) {
    const a = readinessArray(value, template.length)
    if (a.length !== template.length) return readinessInvalid()
    for (let i = 0; i < a.length; i++) readinessOrder(a[i], template[i])
    return
  }
  const d = readinessData(value, Object.keys(template), true), ds = Object.getOwnPropertyDescriptors(template)
  for (const key of Object.keys(ds)) if (ds[key]!.value !== null && typeof ds[key]!.value === 'object') readinessOrder(d[key], ds[key]!.value)
}

const readinessHelpers = createVersionedMissionHelpers({
  version: 3,
  evidence: 'owned-readiness-mission-simulation' as const,
  label: 'Readiness',
  lowerLabel: 'readiness',
  validatePlan: validateReadinessMission,
  toPolicy: globalPolicy,
})
/** Concrete v3 wrapper: preview/encode before committing any accepted policy state. */
export function createReadinessMissionEngine(input: unknown) { return readinessHelpers.createEngine(input) }
export type ReadinessMissionEngine = ReturnType<typeof createReadinessMissionEngine>
/** Replay checks canonical data first, then recomputes every actual decision. Unsigned evidence. */
export function replayReadinessMission(input: unknown): ReadinessMissionEngine { return readinessHelpers.replay(input) }
export function parseReadinessMissionTrace(text: string): ReadinessMissionTrace { return readinessHelpers.parse(text) }

export type TaskMotionMissionAction = ReadinessMissionAction
export type TaskMotionMissionObservation = ReadinessMissionObservation
export type TaskMotionMissionDeclaration = ReadinessMissionDeclaration
export type TaskMotionMissionWire = ReadinessMissionWire
export type TaskMotionMissionReason = ReadinessMissionReason
export interface TaskMotionMissionSnapshot { version: 4, evidence: 'owned-task-motion-mission-simulation', physicalFlightEnabled: false, state: Exclude<MissionState, 'paused'>, taskId: string, targetM: SensorVector | null, payload: MissionSnapshot['payload'], reason: TaskMotionMissionReason, elapsedMs: number, runStartedAtMs: number | null, taskEnteredAtMs: number | null }
export interface TaskMotionMissionTraceRow { observation: TaskMotionMissionObservation, action: TaskMotionMissionAction | null, readiness: TaskMotionMissionWire, result: TaskMotionMissionSnapshot }
export interface TaskMotionMissionTrace { version: 4, evidence: 'owned-task-motion-mission-simulation', plan: TaskMotionMissionPlan, rows: TaskMotionMissionTraceRow[] }

const taskMotionHelpers = createVersionedMissionHelpers({
  version: 4,
  evidence: 'owned-task-motion-mission-simulation' as const,
  label: 'Task-motion',
  lowerLabel: 'task-motion',
  validatePlan: validateTaskMotionMission,
  toPolicy: taskMotionPolicy,
})
/** Concrete v4 wrapper: preview/encode before committing any accepted policy state. */
export function createTaskMotionMissionEngine(input: unknown) { return taskMotionHelpers.createEngine(input) }
export type TaskMotionMissionEngine = ReturnType<typeof createTaskMotionMissionEngine>
/** Replay checks canonical data first, then recomputes every actual decision. Unsigned evidence. */
export function replayTaskMotionMission(input: unknown): TaskMotionMissionEngine { return taskMotionHelpers.replay(input) }
export function parseTaskMotionMissionTrace(text: string): TaskMotionMissionTrace { return taskMotionHelpers.parse(text) }
