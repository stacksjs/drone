import type { SensorVector } from '../sensors/types'
import type { VehicleMissionAction, VehicleMissionObservation, VehicleMissionPlan, VehicleMissionSnapshot, VehicleMissionTask, VehiclePayloadAck, VehiclePayloadCommand, VehicleVtolTransitionCommand, VehicleVtolTransitionObservation } from '../vehicles/types'
import type { MissionState } from './engine'
import { deepEqualJson } from './engine'
import { vehicleKinds } from '../vehicles/types'
import { authorityStates } from '../authority/supervisor'
import { validVector } from '../controls/model'
import { missionGraphBudget } from './graph'
import { utf8ByteLength } from '../shared/utf8'
export const vehicleMissionLimits = Object.freeze({ rows: 9001, bytes: 16 * 1024 * 1024, maximumMs: 180000, scheduleGapMs: 40, revisions: 8 })
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v))
const keys = (v: object, allowed: string[]) => Object.keys(v).every(k => allowed.includes(k))
const id = (v: unknown): v is string => typeof v === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(v)
const number = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
const active = (s: MissionState) => s === 'running' || s === 'paused'
export function vehicleMissionContains(plan: VehicleMissionPlan, p: unknown) {
  return validVector(p) && Math.hypot(p[0], p[1]) <= plan.fence.radiusM && p[2] >= plan.fence.minDownM && p[2] <= plan.fence.maxDownM
}
export function vehicleTaskTarget(plan: VehicleMissionPlan, task: VehicleMissionTask) { return task.kind === 'return' ? [...plan.rallyM] : task.kind === 'vtol-mode' && task.approach ? [...task.anchorM!] : 'positionM' in task ? [...task.positionM] : null }
/** A VTOL transition or wing-borne waypoint may declare one hover and landing route for its failure. */
type RecoverableTask = Extract<VehicleMissionTask, { kind: 'vtol-mode' | 'waypoint' }>
function recoveryRoute(task: VehicleMissionTask): string | undefined { return task.kind === 'vtol-mode' || task.kind === 'waypoint' ? task.onFailure : undefined }
/** Every way into the waypoint must come from a confirmed cruise request, so a failure always starts wing-borne. */
function followsCruise(plan: VehicleMissionPlan, task: VehicleMissionTask, seen = new Set<string>()): boolean {
  if (seen.has(task.id)) return true
  seen.add(task.id)
  const sources = plan.tasks.filter(source => 'next' in source && source.next === task.id || source.kind === 'branch' && [source.then, source.otherwise].includes(task.id))
  return sources.length > 0 && sources.every(source => source.kind === 'vtol-mode' ? source.mode === 'cruise' : ['waypoint', 'branch', 'payload'].includes(source.kind) && followsCruise(plan, source, seen))
}
/** Wing-borne legs hold one altitude. The controller cuts its outputs 2 m away from the requested one, and a transition uses part of that. */
export const vtolCruiseStepM = 1
/** Altitudes the vehicle can have when it enters a task, looking back past tasks that do not name one. */
function altitudesBefore(plan: VehicleMissionPlan, task: VehicleMissionTask, seen = new Set<string>()): number[] {
  if (seen.has(task.id)) return []
  seen.add(task.id)
  return plan.tasks.filter(source => 'next' in source && source.next === task.id || source.kind === 'branch' && [source.then, source.otherwise].includes(task.id))
    .flatMap(source => vehicleTaskTarget(plan, source)?.[2] ?? altitudesBefore(plan, source, seen))
}
/** A declared approach above a landing at the same place, reached only when another task fails. */
function alternateLanding(plan: VehicleMissionPlan, approach: VehicleMissionTask): boolean {
  if (approach.kind !== 'waypoint' || !approach.next || approach.onFailure !== undefined || approach.positionM[2] >= 0) return false
  const land = plan.tasks.find(candidate => candidate.id === approach.next)
  if (!land || land.kind !== 'land' || land.next !== undefined || land.positionM[2] !== 0 || land.positionM[0] !== approach.positionM[0] || land.positionM[1] !== approach.positionM[1]) return false
  return !plan.tasks.some(candidate => 'next' in candidate && candidate.next === approach.id || candidate.kind === 'branch' && [candidate.then, candidate.otherwise].includes(approach.id))
}
export function validateVehicleMission(input: unknown): { plan: VehicleMissionPlan, worstCaseMs: number, requiredWh: number } {
  function invalid(): never { throw new TypeError('Invalid vehicle mission or unsupported profile') }
  if (!object(input) || !keys(input, ['version', 'vehicle', 'id', 'frame', 'altitude', 'terrain', 'origin', 'fence', 'rallyM', 'power', 'start', 'tasks']) || input.version !== 2 || !vehicleKinds.some(kind => kind === input.vehicle) || !id(input.id) || input.frame !== 'LOCAL_NED' || input.altitude !== 'ORIGIN_RELATIVE_DOWN' || input.terrain !== 'DECLARED_MODEL_SURFACE' || !id(input.start)) invalid()
  const p = input as unknown as VehicleMissionPlan
  if (!object(p.origin) || !keys(p.origin, ['latitudeDeg', 'longitudeDeg', 'ellipsoidHeightM']) || !number(p.origin.latitudeDeg, -90, 90) || !number(p.origin.longitudeDeg, -180, 180) || !number(p.origin.ellipsoidHeightM, -500, 10000)
    || !object(p.fence) || !keys(p.fence, ['radiusM', 'minDownM', 'maxDownM']) || !number(p.fence.radiusM, 1, 5000) || !number(p.fence.minDownM, -1000, 0) || !number(p.fence.maxDownM, 0, 10) || p.fence.minDownM >= p.fence.maxDownM || !vehicleMissionContains(p, p.rallyM)
    || !object(p.power) || !keys(p.power, ['availableWh', 'maxW', 'reservePercent']) || !number(p.power.availableWh, 0.01, 10000) || !number(p.power.maxW, 1, 100000) || !number(p.power.reservePercent, 26, 80) || !Array.isArray(p.tasks) || p.tasks.length < 2 || p.tasks.length > 32) invalid()
  const nodes: { id: string, durationMs: number, edges: string[] }[] = []
  for (const t of p.tasks) {
    if (!object(t) || !id(t.id)) invalid()
    let fields = ['id', 'kind'], edges: string[] = [], durationMs = 20
    if (t.kind === 'start') { fields.push('next'); if (t.id !== p.start || !id(t.next)) invalid(); edges = [t.next] }
    else if (t.kind === 'abort') { /* Terminal release, never an emergency landing. */ }
    else if (t.kind === 'vtol-mode') {
      fields.push('mode', 'headingRad', 'timeoutMs', 'next', 'onFailure', 'anchorM', 'approach')
      if (p.vehicle !== 'vtol' || !['hover', 'cruise'].includes(t.mode) || !number(t.headingRad, -Math.PI, Math.PI) || !Number.isSafeInteger(t.timeoutMs) || !number(t.timeoutMs, 100, t.mode === 'hover' ? 45000 : 15000) || !id(t.next)) invalid()
      if (t.onFailure !== undefined && !id(t.onFailure)) invalid()
      if ((t.approach !== undefined || t.anchorM !== undefined) && (t.mode !== 'hover' || t.approach !== 'bounded-approach-v1' || !vehicleMissionContains(p, t.anchorM))) invalid()
      durationMs = t.timeoutMs; edges = t.onFailure === undefined ? [t.next] : [t.next, t.onFailure]
    }
    else if (t.kind === 'branch') {
      fields.push('batteryAtLeast', 'then', 'otherwise')
      if (!number(t.batteryAtLeast, p.power.reservePercent + 1, 100) || !id(t.then) || !id(t.otherwise)) invalid()
      edges = [t.then, t.otherwise]
    }
    else if (t.kind === 'payload') {
      fields.push('operation', 'containerId', 'timeoutMs', 'next', 'onFailure')
      const receiving = t.operation === 'material-receive'
      if (receiving) fields.push('positionM')
      const supported = p.vehicle === 'quadcopter' ? ['camera-still', 'material-drop', 'material-receive'] : p.vehicle === 'fixed-wing' || p.vehicle === 'vtol' ? ['camera-still'] : p.vehicle === 'ground' ? ['camera-still', 'material-drop', 'mower-enable', 'mower-disable'] : p.vehicle === 'surface' ? ['camera-still', 'water-sample'] : ['camera-still', 'inspection-capture']
      if (!supported.includes(t.operation) || (t.containerId !== null && !id(t.containerId)) || (t.operation === 'water-sample' && !id(t.containerId)) || !Number.isSafeInteger(t.timeoutMs) || !number(t.timeoutMs, 100, receiving ? 60000 : 10000) || !id(t.next)) invalid()
      if (p.vehicle === 'quadcopter' && ['material-drop', 'material-receive'].includes(t.operation) && !id(t.containerId)) invalid()
      if (receiving && (!Number.isSafeInteger(t.timeoutMs) || !vehicleMissionContains(p, t.positionM) || t.positionM[2] < -1 || t.positionM[2] > 0)) invalid()
      if (t.onFailure !== undefined && (p.vehicle !== 'quadcopter' || !['camera-still', 'material-drop', 'material-receive'].includes(t.operation) || !id(t.onFailure))) invalid()
      durationMs = t.timeoutMs; edges = t.onFailure === undefined ? [t.next] : [t.next, t.onFailure]
    }
    else if (['takeoff', 'waypoint', 'land', 'stop', 'loiter', 'return'].includes(t.kind)) {
      fields = [...fields, 'acceptanceM', 'maxArrivalSpeedMps', 'settleMs', 'timeoutMs', 'next']
      if (t.kind !== 'return') { fields.push('positionM'); if (!vehicleMissionContains(p, (t as { positionM?: unknown }).positionM)) invalid() }
      if (!('acceptanceM' in t) || !number(t.acceptanceM, 0.05, 150) || !number(t.maxArrivalSpeedMps, 0.05, 50) || !Number.isSafeInteger(t.settleMs) || !number(t.settleMs, 0, 10000) || !Number.isSafeInteger(t.timeoutMs) || !number(t.timeoutMs, 1000, 60000) || t.settleMs >= t.timeoutMs) invalid()
      if ((t.kind === 'takeoff' || t.kind === 'land') && !['quadcopter', 'fixed-wing', 'vtol', 'airship', 'helicopter'].includes(p.vehicle)) invalid()
      if (t.kind === 'stop' && (['quadcopter', 'fixed-wing', 'vtol', 'airship', 'helicopter'].includes(p.vehicle) || t.maxArrivalSpeedMps > 0.5)) invalid()
      if (t.kind === 'land' && t.maxArrivalSpeedMps > 2) invalid()
      const terminal = t.kind === 'land' || t.kind === 'stop'
      if (!terminal && !id(t.next)) invalid()
      if (t.kind === 'waypoint') { fields.push('onFailure'); if (t.onFailure !== undefined && (!['vtol', 'quadcopter'].includes(p.vehicle) || !id(t.onFailure))) invalid() }
      if (t.next !== undefined && !id(t.next)) invalid()
      durationMs = t.timeoutMs; edges = [t.next, recoveryRoute(t)].filter(edge => edge !== undefined)
    }
    else invalid()
    if (!keys(t, fields)) invalid()
    nodes.push({ id: t.id, durationMs, edges })
  }
  for (const task of p.tasks) {
    if (p.vehicle === 'vtol' && (task.kind === 'waypoint' || task.kind === 'vtol-mode' && task.approach !== undefined) && followsCruise(p, task)) {
      const down = vehicleTaskTarget(p, task)![2]!
      if (altitudesBefore(p, task).some(before => Math.abs(before - down) > vtolCruiseStepM)) throw new RangeError(`VTOL cruise altitude may change by at most ${vtolCruiseStepM} m between tasks`)
    }
    if (task.kind === 'payload' && task.onFailure !== undefined) {
      const approach = p.tasks.find(candidate => candidate.id === task.onFailure)
      if (!approach || !alternateLanding(p, approach)) invalid()
    }
    if (p.vehicle === 'quadcopter' && task.kind === 'waypoint') {
      if (task.onFailure === undefined) continue
      const approach = p.tasks.find(candidate => candidate.id === task.onFailure)
      if (!approach || approach.id === task.id || !alternateLanding(p, approach)) invalid()
      continue
    }
    const route = recoveryRoute(task)
    if (route === undefined) continue
    if (task.kind === 'waypoint' && !followsCruise(p, task)) invalid()
    const hover = p.tasks.find(candidate => candidate.id === route)
    if (!hover || hover.kind !== 'vtol-mode' || hover.mode !== 'hover' || hover.onFailure !== undefined || hover.approach !== undefined) invalid()
    const land = p.tasks.find(candidate => candidate.id === hover.next)
    if (!land || land.kind !== 'land' || land.next !== undefined || land.positionM[2] !== 0) invalid()
    // Failure routes are one-way, finite hover -> contact paths, never normal success or retries.
    if (p.tasks.some(candidate => 'next' in candidate && candidate.next === hover.id || candidate.kind === 'branch' && [candidate.then, candidate.otherwise].includes(hover.id))) invalid()
  }
  if (p.tasks.find(t => t.id === p.start)?.kind !== 'start') invalid()
  const worstCaseMs = missionGraphBudget(nodes, p.start, vehicleMissionLimits.maximumMs)
  const requiredWh = p.power.maxW * worstCaseMs / 3600000
  if (requiredWh > p.power.availableWh * (1 - p.power.reservePercent / 100)) throw new RangeError('Vehicle mission cannot preserve energy reserve')
  return { plan: structuredClone(p), worstCaseMs, requiredWh }
}
/** Version 3 adds samples without a position, version 4 adds accepted or refused changes to the plan. */
export interface VehicleMissionTrace { version: 2 | 3 | 4, evidence: 'owned-vehicle-mission-simulation', plan: VehicleMissionPlan, rows: { observation: VehicleMissionObservation, action: VehicleMissionAction | null, result: VehicleMissionSnapshot, revision?: VehicleMissionPlan }[] }
const traceVersion = (rows: VehicleMissionTrace['rows']) => rows.some(row => row.revision) ? 4 : rows.some(row => row.observation.positionM === null) ? 3 : 2
/** The recording up to one moment. Without its later changes to the plan it is an older version again. */
export function cutVehicleMissionTrace(trace: VehicleMissionTrace, atMs: number): VehicleMissionTrace {
  const rows = trace.rows.filter(row => row.observation.nowMs <= atMs)
  return { ...trace, version: trace.version === 4 ? traceVersion(rows) : trace.version, rows }
}
function validAckPosition(value: unknown): value is SensorVector {
  return validVector(value) && [0, 1, 2].every(i => Object.hasOwn(value, i))
}
function validAck(value: unknown): value is VehiclePayloadAck {
  if (!object(value) || !keys(value, ['eventId', 'taskId', 'operation', 'containerId', 'capturedAtMs', 'reference', 'positionM', 'outcome', 'metadata']) || typeof value.eventId !== 'string' || value.eventId.length > 200 || !id(value.taskId) || !['camera-still', 'water-sample', 'material-drop', 'material-receive', 'mower-enable', 'mower-disable', 'inspection-capture'].includes(value.operation as string) || (value.containerId !== null && !id(value.containerId)) || !Number.isSafeInteger(value.capturedAtMs) || (value.capturedAtMs as number) < 0 || typeof value.reference !== 'string' || value.reference.length > 120 || !validAckPosition(value.positionM) || !['confirmed', 'rejected', 'uncertain'].includes(value.outcome as string)) return false
  if (value.metadata !== undefined && (!object(value.metadata) || Object.keys(value.metadata).length > 32 || Object.entries(value.metadata).some(([key, item]) => !/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(key) || !(typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item)) || (typeof item === 'string' && item.length <= 160))))) return false
  return true
}
function receivingAtPad(task: Extract<VehicleMissionTask, { operation: 'material-receive' }>, o: VehicleMissionObservation) {
  return o.onGround && o.positionM !== null && o.velocityMps !== null && Math.hypot(...o.velocityMps) <= .1
    && Math.hypot(...o.positionM.map((n, i) => n - task.positionM[i]!)) <= .2
}
function validTransition(value: unknown): value is VehicleVtolTransitionObservation {
  return object(value) && keys(value, ['evidence', 'eventId', 'taskId', 'mode', 'reference', 'capturedAtMs', 'measurementCapturedAtMs', 'phase', 'outcome', 'reason'])
    && value.evidence === 'modeled-vtol-controller-observation' && typeof value.eventId === 'string' && value.eventId.length <= 256 && id(value.taskId) && ['hover', 'cruise'].includes(value.mode as string)
    && typeof value.reference === 'string' && value.reference.length <= 120 && Number.isSafeInteger(value.capturedAtMs) && (value.capturedAtMs as number) >= 0
    && Number.isSafeInteger(value.measurementCapturedAtMs) && (value.measurementCapturedAtMs as number) >= 0 && (value.measurementCapturedAtMs as number) <= (value.capturedAtMs as number)
    && ['hover', 'front-transition', 'cruise', 'back-transition'].includes(value.phase as string) && ['progress', 'confirmed', 'aborted'].includes(value.outcome as string)
    && typeof value.reason === 'string' && /^[a-z][a-z0-9-]{0,79}$/.test(value.reason)
}
/** What a change to the plan may not touch: the vehicle, the place, its limits and its energy. */
const missionScope = ({ vehicle, id, origin, fence, rallyM, power }: VehicleMissionPlan) => JSON.stringify([vehicle, id, origin.latitudeDeg, origin.longitudeDeg, origin.ellipsoidHeightM, fence.radiusM, fence.minDownM, fence.maxDownM, rallyM, power.availableWh, power.maxW, power.reservePercent])
const taskContent = (task: VehicleMissionTask) => JSON.stringify(Object.entries(task).sort(([a], [b]) => a < b ? -1 : 1))
/** A plan that needs too much energy is well formed, so it is refused later with a reason instead of thrown here. */
function readChange(input: unknown) {
  const plan = structuredClone(input)
  try { return validateVehicleMission(plan) }
  catch (error) { if (!(error instanceof RangeError)) throw error }
  return { plan: plan as VehicleMissionPlan, worstCaseMs: Infinity }
}
/** V2 mission policy shared by all vehicle profiles. It has no transport or arming capability. */
export function createVehicleMissionEngine(input: unknown) {
  const accepted = validateVehicleMission(input), original = accepted.plan
  let plan = original, worstCaseMs = accepted.worstCaseMs, tasks = new Map(plan.tasks.map(t => [t.id, t]))
  const entered = new Set([plan.start]), known = new Map(plan.tasks.map(t => [t.id, taskContent(t)]))
  const hasTransitions = plan.tasks.some(t => t.kind === 'vtol-mode')
  const graph = plan.tasks.map(task => ({ id: task.id, durationMs: 'timeoutMs' in task ? task.timeoutMs : 20, edges: task.kind === 'branch' ? [task.then, task.otherwise] : 'next' in task && task.next ? [task.next, recoveryRoute(task)].filter(edge => edge !== undefined) : [] }))
  function capturePlanning(task: Extract<VehicleMissionTask, { kind: 'vtol-mode' }>) {
    const roots = task.onFailure ? [task.next, task.onFailure] : [task.next]
    const budgets = roots.map(root => {
      const reachable = new Set<string>()
      function visit(id: string) { if (reachable.has(id)) return; reachable.add(id); for (const edge of graph.find(node => node.id === id)!.edges) visit(edge) }
      visit(root)
      return missionGraphBudget(graph.filter(node => reachable.has(node.id)), root, vehicleMissionLimits.maximumMs)
    })
    return { method: 'bounded-approach-v1' as const, remainingMissionMs: Math.max(...budgets), power: structuredClone(plan.power), fence: structuredClone(plan.fence) }
  }
  let state: MissionState = 'ready', taskId = plan.start, reason = 'awaiting-operator-start'
  let lastNow: number | null = null, startedAt: number | null = null, reference: string | null = null, taskElapsedMs = 0, settledMs = 0
  let targetM: VehicleMissionSnapshot['targetM'] = null, holdM: VehicleMissionSnapshot['targetM'] = null, pending: VehiclePayloadCommand | null = null
  let transition: VehicleVtolTransitionCommand | null = null
  let recovery: VehicleMissionSnapshot['recovery']
  let recoveryPauseRequested = false
  let payloadFailure: VehicleMissionSnapshot['payloadFailure']
  let diversion: VehicleMissionSnapshot['diversion']
  let revision: VehicleMissionSnapshot['revision']
  let transitionObservation: { capturedAtMs: number, measurementCapturedAtMs: number, signature: string } | null = null
  const rows: VehicleMissionTrace['rows'] = []
  function snapshot(): VehicleMissionSnapshot { return { version: 2, vehicle: plan.vehicle, evidence: 'owned-vehicle-mission-simulation', physicalFlightEnabled: false, state, taskId, taskKind: tasks.get(taskId)!.kind, targetM: targetM ? [...targetM] : null, payload: pending ? structuredClone(pending) : null, reason, elapsedMs: startedAt === null || lastNow === null ? 0 : lastNow - startedAt, ...(hasTransitions ? { transition: transition ? structuredClone(transition) : null } : {}), ...(recovery ? { recovery: { ...recovery } } : {}), ...(payloadFailure ? { payloadFailure: { ...payloadFailure } } : {}), ...(diversion ? { diversion: { ...diversion } } : {}), ...(revision ? { revision: { ...revision } } : {}) } }
  function block(why: string) { state = 'blocked'; reason = why; targetM = null; pending = null; transition = null; transitionObservation = null }
  function advance(next: string) {
    taskId = next; entered.add(next); taskElapsedMs = 0; settledMs = 0; pending = null; transition = null; transitionObservation = null; recoveryPauseRequested = false; reason = 'task-entered'
    const task = tasks.get(next)!
    const goal = vehicleTaskTarget(plan, task)
    if (goal) targetM = goal as VehicleMissionSnapshot['targetM']
    if (task.kind === 'abort') { state = 'aborted'; targetM = null; reason = 'mission-abort-task' }
  }
  function readTransitionObservation(o: VehicleMissionObservation) {
    const observed = o.transition
    if (!observed) return null
    const command = transition!
    const phases = command.mode === 'hover' ? ['hover', 'back-transition'] : ['front-transition', 'cruise']
    if (observed.eventId !== command.eventId || observed.taskId !== command.taskId || observed.mode !== command.mode || observed.reference !== command.reference
      || observed.capturedAtMs < command.issuedAtMs || observed.capturedAtMs >= command.expiresAtMs || observed.capturedAtMs > o.nowMs || o.nowMs - observed.capturedAtMs > 120
      || observed.measurementCapturedAtMs < command.issuedAtMs || o.nowMs - observed.measurementCapturedAtMs > 120
      || observed.outcome === 'confirmed' && observed.phase !== command.mode || observed.outcome === 'progress' && !phases.includes(observed.phase)) { block('vtol-transition-outcome-uncertain'); return null }
    const signature = JSON.stringify(Object.entries(observed).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    if (transitionObservation && (observed.capturedAtMs < transitionObservation.capturedAtMs || observed.measurementCapturedAtMs < transitionObservation.measurementCapturedAtMs || observed.capturedAtMs === transitionObservation.capturedAtMs && signature !== transitionObservation.signature)) { block('vtol-transition-observation-replayed'); return null }
    transitionObservation = { capturedAtMs: observed.capturedAtMs, measurementCapturedAtMs: observed.measurementCapturedAtMs, signature }
    return observed
  }
  function beginRecovery(task: RecoverableTask, o: VehicleMissionObservation, cause: NonNullable<VehicleMissionSnapshot['recovery']>['cause']) {
    if (!task.onFailure || recovery || !o.healthy || !o.positionM || !o.velocityMps) return false
    const failedEventId = transition?.eventId ?? null, hover = tasks.get(task.onFailure)!
    if (hover.kind !== 'vtol-mode') return false
    advance(hover.id); state = 'running'
    recovery = { failedEventId, failedTaskId: task.id, hoverTaskId: hover.id, triggeredAtMs: o.nowMs, cause, ...(cause === 'operator-abort' ? { abortRequestedAtMs: o.nowMs } : {}) }
    transition = { eventId: `${plan.id}:${reference}:${hover.id}`, taskId: hover.id, mode: 'hover', headingRad: hover.headingRad, issuedAtMs: o.nowMs, expiresAtMs: o.nowMs + hover.timeoutMs, positionM: [...o.positionM], reference: reference!, ...(failedEventId ? { supersedesEventId: failedEventId } : {}) }
    targetM = [...transition.positionM]; reason = 'vtol-transition-recovery-requested'
    return true
  }
  /** A changed plan begins with a start task in the air. Its first waypoint then says where an abort lands. */
  function airborneStart(task: VehicleMissionTask, o: VehicleMissionObservation) {
    return revision && task.kind === 'start' && !o.onGround ? tasks.get(task.next) : undefined
  }
  /** A quadcopter leaves a failed waypoint for its declared alternate landing, once. */
  function divertWaypoint(task: VehicleMissionTask, o: VehicleMissionObservation, cause: NonNullable<VehicleMissionSnapshot['diversion']>['cause']) {
    if (plan.vehicle !== 'quadcopter' || task.kind !== 'waypoint' || !task.onFailure || diversion || payloadFailure || !o.healthy || !o.positionM || !o.velocityMps) return false
    const approach = tasks.get(task.onFailure)!
    if (approach.kind !== 'waypoint' || !approach.next) return false
    advance(approach.id); state = 'running'
    diversion = { failedTaskId: task.id, cause, triggeredAtMs: o.nowMs, approachTaskId: approach.id, landingTaskId: approach.next, ...(cause === 'abort' ? { abortRequestedAtMs: o.nowMs } : {}) }
    reason = 'waypoint-diversion'
    return true
  }
  function divertPayload(task: Extract<VehicleMissionTask, { kind: 'payload' }>, o: VehicleMissionObservation, cause: NonNullable<VehicleMissionSnapshot['payloadFailure']>['reason']) {
    if (!task.onFailure || payloadFailure || !pending || !o.healthy || !o.positionM || !o.velocityMps || pending.reference !== o.reference) return false
    const approach = tasks.get(task.onFailure)!
    if (approach.kind !== 'waypoint' || !approach.next) return false
    payloadFailure = { eventId: pending.eventId, taskId: task.id, operation: task.operation, containerId: task.containerId, reason: cause, triggeredAtMs: o.nowMs, approachTaskId: approach.id, landingTaskId: approach.next }
    advance(approach.id); reason = 'payload-failure-diversion'
    return true
  }
  /**
   * Replaces the work ahead of a paused mission. The new plan covers only what is left, starting where the vehicle
   * holds. It keeps the fence, energy and time limits of the first plan, and a refusal changes nothing.
   */
  function replan(next: VehicleMissionPlan, remainingMs: number, o: VehicleMissionObservation): string {
    if (state !== 'paused' || pending || recovery || diversion || payloadFailure) return 'replan-needs-a-paused-mission'
    // A mode change is one planned sequence with its own recovery, so it is not taken apart in flight.
    if (hasTransitions || next.tasks.some(task => task.kind === 'vtol-mode')) return 'replan-vtol-mode-refused'
    if (missionScope(next) !== missionScope(original)) return 'replan-scope-changed'
    if ((revision?.count ?? 0) >= vehicleMissionLimits.revisions) return 'replan-limit-reached'
    for (const task of next.tasks) {
      const content = known.get(task.id)
      if (content !== undefined && content !== taskContent(task)) return 'replan-task-redefined'
      if (entered.has(task.id) && task.id !== taskId) return 'replan-task-repeated'
      // An abort task stops the motors, wherever the vehicle is.
      if (task.kind === 'abort' && content === undefined) return 'replan-abort-task-refused'
    }
    const { power } = plan, elapsedMs = o.nowMs - startedAt!, totalMs = elapsedMs + remainingMs, wattHours = (ms: number) => power.maxW * ms / 3600000
    if (wattHours(totalMs) > power.availableWh * (1 - power.reservePercent / 100) || o.batteryPercent < power.reservePercent + 100 * wattHours(remainingMs) / power.availableWh) return 'replan-energy-reserve'
    if (totalMs > vehicleMissionLimits.maximumMs) return 'replan-too-long'
    revision = { count: (revision?.count ?? 0) + 1, acceptedAtMs: o.nowMs, interruptedTaskId: taskId }
    plan = next; worstCaseMs = totalMs; tasks = new Map(plan.tasks.map(task => [task.id, task]))
    for (const task of plan.tasks) known.set(task.id, taskContent(task))
    taskId = plan.start; entered.add(taskId); taskElapsedMs = 0; settledMs = 0
    return 'replan-accepted-awaiting-resume'
  }
  return {
    snapshot,
    trace(): VehicleMissionTrace { return structuredClone({ version: traceVersion(rows), evidence: 'owned-vehicle-mission-simulation', plan: original, rows }) },
    /** `replan` needs the new plan as `change`. A malformed one throws before anything is recorded or changed. */
    step(inputObservation: VehicleMissionObservation, action?: VehicleMissionAction, change?: unknown): VehicleMissionSnapshot {
      if (rows.length >= vehicleMissionLimits.rows) { block('mission-trace-capacity'); throw new RangeError('Vehicle mission trace exhausted') }
      if ((action === 'replan') !== (change !== undefined)) throw new TypeError('A replan needs exactly one new plan')
      const revised = action === 'replan' ? readChange(change) : null, recorded = revised ? { revision: revised.plan } : {}
      let o: VehicleMissionObservation
      try { o = structuredClone(inputObservation) }
      catch { block('invalid-observation-or-clock'); throw new TypeError('Invalid vehicle mission observation') }
      if (!object(o) || !keys(o, ['kind', 'nowMs', 'reference', 'origin', 'healthy', 'positionM', 'velocityMps', 'authority', 'batteryPercent', 'onGround', 'payloadAck', ...(hasTransitions ? ['transition'] : [])]) || Object.keys(o).length !== (hasTransitions ? 12 : 11) || o.kind !== 'simulation' || !Number.isSafeInteger(o.nowMs) || o.nowMs < 0 || (lastNow !== null && o.nowMs <= lastNow) || typeof o.reference !== 'string' || o.reference.length > 120 || !/^[1-9][0-9]{0,19}:[0-9]+,[0-9]+,[0-9]+,[0-9]+,[0-9]+$/.test(o.reference) || !object(o.origin) || !keys(o.origin, ['latitudeDeg', 'longitudeDeg', 'ellipsoidHeightM']) || o.origin.latitudeDeg !== plan.origin.latitudeDeg || o.origin.longitudeDeg !== plan.origin.longitudeDeg || o.origin.ellipsoidHeightM !== plan.origin.ellipsoidHeightM || typeof o.healthy !== 'boolean' || typeof o.onGround !== 'boolean' || !(o.healthy === false && o.positionM === null && o.velocityMps === null || validVector(o.positionM) && validVector(o.velocityMps)) || !authorityStates.includes(o.authority) || !number(o.batteryPercent, 0, 100) || (o.payloadAck !== null && !validAck(o.payloadAck)) || (hasTransitions && o.transition !== null && !validTransition(o.transition)) || (action !== undefined && !['start', 'pause', 'resume', 'abort', 'recover', 'replan'].includes(action))) { block('invalid-observation-or-clock'); throw new TypeError('Invalid vehicle mission observation') }
      const dt = lastNow === null ? 0 : o.nowMs - lastNow, previousState = state
      lastNow = o.nowMs
      if (o.positionM === null || o.velocityMps === null) {
        if (active(state)) block('estimator-loss')
        else if (state === 'ready' && action === 'start') block('mission-start-interlocks')
        else if (state === 'ready' && action === 'abort') { state = 'aborted'; reason = 'operator-abort'; targetM = null }
        const result = snapshot()
        rows.push({ observation: o, action: action ?? null, result: structuredClone(result), ...recorded })
        return result
      }
      if (active(state)) {
        if (dt > vehicleMissionLimits.scheduleGapMs && action !== 'recover') block('mission-schedule-gap')
        else if (o.reference !== reference) block('estimator-reference-changed')
        else if (!o.healthy) block('estimator-loss')
        else if (!vehicleMissionContains(plan, o.positionM)) block('mission-fence-breach')
        else if (o.authority !== 'autonomous') block('authority-revoked')
        else if (o.batteryPercent <= plan.power.reservePercent) block('mission-battery-reserve')
        else if (o.nowMs - startedAt! > worstCaseMs) block('mission-endurance-exhausted')
        else if (o.payloadAck !== null && pending === null) block('unsolicited-payload-ack')
        else if (o.transition && transition === null) block('unsolicited-vtol-transition')
      }
      const currentTask = tasks.get(taskId)!
      if (action === 'abort' && (active(state) || state === 'ready')) {
        const task = currentTask
        if (recovery && active(state)) { recovery.abortRequestedAtMs ??= o.nowMs; state = 'running'; reason = 'vtol-recovery-abort-requested' }
        // It is already on its way down. Stopping the motors would drop it.
        else if (diversion && active(state)) { diversion.abortRequestedAtMs ??= o.nowMs; state = 'running'; reason = 'diversion-abort-requested' }
        else if (payloadFailure && active(state)) { payloadFailure.abortRequestedAtMs ??= o.nowMs; state = 'running'; reason = 'payload-diversion-abort-requested' }
        else if (active(state) && divertWaypoint(airborneStart(task, o) ?? task, o, 'abort')) { /* Declared alternate. */ }
        else if (active(state) && (task.kind === 'vtol-mode' || task.kind === 'waypoint') && task.onFailure) {
          if (transition) readTransitionObservation(o)
          if (active(state)) beginRecovery(task, o, 'operator-abort')
        }
        else { state = 'aborted'; reason = 'operator-abort'; targetM = null; pending = null; transition = null; transitionObservation = null }
      }
      else if (action === 'start' && state === 'ready') {
        const needed = plan.power.reservePercent + 100 * plan.power.maxW * worstCaseMs / 3600000 / plan.power.availableWh
        if (!o.healthy || o.authority !== 'autonomous' || !o.onGround || Math.hypot(...o.velocityMps) > 0.1 || !vehicleMissionContains(plan, o.positionM) || o.batteryPercent < needed || o.payloadAck !== null || o.transition) block('mission-start-interlocks')
        else { state = 'running'; startedAt = o.nowMs; reference = o.reference; holdM = [...o.positionM]; targetM = [...o.positionM]; reason = 'operator-start' }
      }
      else if ((action === 'pause' && state === 'running') || (action === 'recover' && active(state))) {
        if (pending) block('payload-recovery-uncertain')
        else if (transition || (currentTask.kind === 'vtol-mode' && currentTask.onFailure) || (action === 'recover' && currentTask.kind === 'waypoint' && currentTask.onFailure && plan.vehicle === 'vtol')) {
          const task = currentTask
          if (recovery && recovery.hoverTaskId === task.id) { recoveryPauseRequested = true; reason = 'vtol-recovery-already-in-progress' }
          else if ((task.kind === 'vtol-mode' || task.kind === 'waypoint') && task.onFailure) {
            if (transition) readTransitionObservation(o)
            if (active(state) && !beginRecovery(task, o, action === 'pause' ? 'operator-pause' : 'operator-recover')) block('vtol-transition-recovery-uncertain')
          }
          else block('vtol-transition-recovery-uncertain')
        }
        else { state = 'paused'; holdM = [...o.positionM]; settledMs = 0; reason = action === 'recover' ? 'checkpoint-recovered-awaiting-resume' : 'operator-pause' }
      }
      else if (revised && active(state)) reason = replan(revised.plan, revised.worstCaseMs, o)
      else if (action === 'resume' && state === 'paused') { state = 'running'; settledMs = 0; reason = 'operator-resume' }
      if (state === 'paused') targetM = holdM ? [...holdM] : null
      if (state === 'running' && recovery?.triggeredAtMs !== o.nowMs && diversion?.triggeredAtMs !== o.nowMs) {
        const t = tasks.get(taskId)!, executionDt = previousState === 'ready' || previousState === 'paused' ? 0 : dt
        taskElapsedMs += executionDt
        if ('timeoutMs' in t && taskElapsedMs >= t.timeoutMs) {
          if (t.kind === 'payload' && t.onFailure) { if (!divertPayload(t, o, 'timeout')) block('payload-outcome-uncertain') }
          else if (t.kind === 'vtol-mode' && transition && t.onFailure) {
            readTransitionObservation(o)
            if (active(state) && !beginRecovery(t, o, 'timeout')) block('vtol-transition-outcome-uncertain')
          }
          else if (t.kind === 'waypoint' && t.onFailure) { if (!divertWaypoint(t, o, 'timeout') && !beginRecovery(t, o, 'timeout')) block('task-timeout') }
          else block(t.kind === 'payload' ? 'payload-outcome-uncertain' : t.kind === 'vtol-mode' ? 'vtol-transition-outcome-uncertain' : 'task-timeout')
        }
        else if (t.kind === 'abort') { state = 'aborted'; reason = 'mission-abort-task'; targetM = null }
        else if (t.kind === 'start') advance(t.next)
        else if (t.kind === 'branch') { advance(o.batteryPercent >= t.batteryAtLeast ? t.then : t.otherwise); reason = 'battery-branch' }
        else if (t.kind === 'vtol-mode') {
          if (!transition) {
            transition = { eventId: `${plan.id}:${reference}:${t.id}`, taskId: t.id, mode: t.mode, headingRad: t.headingRad, issuedAtMs: o.nowMs, expiresAtMs: o.nowMs + t.timeoutMs - taskElapsedMs, positionM: t.approach ? [...t.anchorM!] : [...o.positionM], reference: reference!, ...(t.approach ? { planning: capturePlanning(t) } : {}) }
            reason = 'vtol-transition-requested'
          }
          targetM = [...transition.positionM]
          const observed = readTransitionObservation(o)
          if (observed) {
            if (observed.outcome === 'aborted') { if (!beginRecovery(t, o, 'controller-aborted')) block('vtol-transition-aborted') }
            else if (observed.outcome === 'confirmed') {
              const holdAfterRecovery = recovery?.hoverTaskId === t.id && (['operator-pause', 'operator-recover'].includes(recovery.cause) || recoveryPauseRequested) && recovery.abortRequestedAtMs === undefined
              advance(t.next); reason = 'vtol-transition-confirmed'
              if (holdAfterRecovery) { state = 'paused'; holdM = [...o.positionM]; targetM = [...holdM]; reason = 'vtol-recovery-hover-awaiting-resume' }
            }
            else reason = 'vtol-transition-progress'
          }
        }
        else if (t.kind === 'payload' && t.operation === 'material-receive' && !receivingAtPad(t, o)) block('material-receive-interlocks')
        else if (t.kind === 'payload') {
          pending ??= { eventId: `${plan.id}:${reference}:${t.id}`, taskId: t.id, operation: t.operation, containerId: t.containerId, issuedAtMs: o.nowMs, expiresAtMs: o.nowMs + t.timeoutMs - taskElapsedMs, positionM: [...o.positionM], reference: reference! }
          const ack = o.payloadAck
          if (ack) {
            const separationM = Math.hypot(...ack.positionM.map((n, i) => n - pending!.positionM[i]!))
            const scopeMismatch = ack.eventId !== pending.eventId || ack.taskId !== pending.taskId || ack.operation !== pending.operation || ack.containerId !== pending.containerId || ack.reference !== pending.reference || ack.capturedAtMs < pending.issuedAtMs || ack.capturedAtMs >= pending.expiresAtMs || ack.capturedAtMs > o.nowMs || o.nowMs - ack.capturedAtMs > 200 || !Number.isFinite(separationM) || separationM > 1
            if (scopeMismatch || ack.outcome !== 'confirmed') { if (!divertPayload(t, o, scopeMismatch ? 'scope-mismatch' : ack.outcome === 'rejected' ? 'rejected' : 'uncertain')) block('payload-outcome-uncertain') }
            else { advance(t.next); reason = 'payload-confirmed' }
          }
        }
        else {
          const goal = vehicleTaskTarget(plan, t)!
          targetM = goal as VehicleMissionSnapshot['targetM']
          const reached = Math.hypot(...o.positionM.map((n, i) => n - goal[i]!)) <= t.acceptanceM && Math.hypot(...o.velocityMps) <= t.maxArrivalSpeedMps && (!['land', 'stop'].includes(t.kind) || o.onGround)
          settledMs = reached ? settledMs + executionDt : 0
          if (reached && settledMs >= t.settleMs) {
            holdM = [...goal] as VehicleMissionSnapshot['targetM']
            if (t.next) advance(t.next)
            else {
              const abortLanded = t.kind === 'land' && (recovery ?? diversion ?? payloadFailure)?.abortRequestedAtMs !== undefined
              state = abortLanded ? 'aborted' : 'completed'; reason = t.kind === 'land' ? payloadFailure ? abortLanded ? 'payload-diversion-abort-landed' : 'payload-diversion-landed' : diversion ? abortLanded ? 'abort-landed' : 'diversion-landed' : abortLanded ? 'vtol-abort-landed' : recovery ? 'vtol-recovery-landed' : 'landed' : 'stopped'; targetM = null
            }
          }
        }
      }
      // Intake must inhibit the first control frame, including entry directly from start.
      const entered = tasks.get(taskId)!
      if (state === 'running' && entered.kind === 'payload' && entered.operation === 'material-receive') {
        if (!receivingAtPad(entered, o)) block('material-receive-interlocks')
        else pending ??= { eventId: `${plan.id}:${reference}:${entered.id}`, taskId: entered.id, operation: entered.operation, containerId: entered.containerId, issuedAtMs: o.nowMs, expiresAtMs: o.nowMs + entered.timeoutMs - taskElapsedMs, positionM: [...o.positionM], reference: reference! }
      }
      const result = snapshot()
      rows.push({ observation: o, action: action ?? null, result: structuredClone(result), ...recorded })
      return result
    },
  }
}
export function replayVehicleMission(trace: VehicleMissionTrace) {
  if (!object(trace) || !keys(trace, ['version', 'evidence', 'plan', 'rows']) || ![2, 3, 4].includes(trace.version) || trace.evidence !== 'owned-vehicle-mission-simulation' || !Array.isArray(trace.rows) || trace.rows.length > vehicleMissionLimits.rows) throw new TypeError('Invalid vehicle mission trace')
  if (trace.version === 4 && !trace.rows.some(row => row?.revision)) throw new TypeError('Vehicle mission trace version 4 requires a changed plan')
  const engine = createVehicleMissionEngine(trace.plan)
  for (const row of trace.rows) {
    if (!object(row) || !keys(row, ['observation', 'action', 'result', 'revision']) || (row.action !== null && !['start', 'pause', 'resume', 'abort', 'recover', 'replan'].includes(row.action)) || (row.action === 'replan') !== (row.revision !== undefined)) throw new TypeError('Invalid vehicle mission trace row')
    if (trace.version === 2 && row.observation?.positionM === null) throw new TypeError('Unavailable navigation requires vehicle mission trace version 3')
    if (trace.version !== 4 && row.revision) throw new TypeError('A changed plan requires vehicle mission trace version 4')
    if (!deepEqualJson(engine.step(row.observation, row.action ?? undefined, row.revision), row.result)) throw new TypeError('Vehicle mission trace decision mismatch')
  }
  return engine
}
export function parseVehicleMissionTrace(text: string): VehicleMissionTrace {
  if (utf8ByteLength(text) > vehicleMissionLimits.bytes) throw new RangeError('Vehicle mission trace exceeds 16 MiB')
  let trace: VehicleMissionTrace
  try { trace = JSON.parse(text) }
  catch { throw new TypeError('Invalid vehicle mission trace JSON') }
  return replayVehicleMission(trace).trace()
}
export function recoverVehicleMission(trace: VehicleMissionTrace, observation: VehicleMissionObservation) {
  const engine = replayVehicleMission(trace)
  if (!active(engine.snapshot().state) || engine.step(observation, 'recover').state !== 'paused') throw new TypeError('Vehicle checkpoint cannot recover without supervised compatible authority')
  return engine
}
/** Verify the whole recording before selecting an active prefix without pending payload or transition work. */
export function checkpointVehicleMission(trace: VehicleMissionTrace, atMs: number): VehicleMissionTrace {
  const whole = replayVehicleMission(trace).trace()
  if (!Number.isSafeInteger(atMs) || atMs < 0 || !whole.rows.some(row => row.observation.nowMs === atMs)) throw new RangeError('Checkpoint epoch must match a recorded observation')
  const verified = cutVehicleMissionTrace(whole, atMs)
  const snapshot = replayVehicleMission(verified).snapshot()
  if (!active(snapshot.state) || snapshot.payload !== null || snapshot.transition || snapshot.taskKind === 'vtol-mode') throw new TypeError('Vehicle mission checkpoint is not resumable or has an uncertain payload')
  return verified
}
/** Operator resume never clears authority faults or retries a pending payload. */
export function resumeVehicleMission(trace: VehicleMissionTrace, observation: VehicleMissionObservation) {
  const engine = replayVehicleMission(trace)
  if (engine.snapshot().state !== 'paused') throw new TypeError('Vehicle mission resume requires a paused checkpoint')
  const result = engine.step(observation, 'resume')
  const plannedAbort = result.state === 'aborted' && result.taskKind === 'abort'
  if (result.state !== 'running' && result.state !== 'completed' && !plannedAbort) throw new TypeError(`Vehicle mission resume rejected: ${result.reason}`)
  return engine
}
