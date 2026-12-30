import type { VehicleMissionAction, VehicleMissionObservation, VehicleMissionPlan, VehicleMissionTask } from '../../resources/functions/drone/vehicles/types'
import { expect, test } from 'bun:test'
import { simulateCarrierCrossing } from '../../resources/functions/drone/cargo/crossing'
import { parseOwnedMissionTrace, replayOwnedMissionAt } from '../../resources/functions/drone/missions/recording'
import { checkpointVehicleMission, createVehicleMissionEngine, parseVehicleMissionTrace, replayVehicleMission, resumeVehicleMission } from '../../resources/functions/drone/missions/vehicle'

const spatial = { acceptanceM: .2, maxArrivalSpeedMps: .2, settleMs: 100, timeoutMs: 20000 }
const drive = (id: string, x: number, next: string, timeoutMs = 20000): VehicleMissionTask => ({ id, kind: 'waypoint', positionM: [x, 0, 0], ...spatial, timeoutMs, next })
const park = (x: number, id = 'park'): VehicleMissionTask => ({ id, kind: 'stop', positionM: [x, 0, 0], ...spatial, timeoutMs: 3000 })
const plan = (start: string, ...tasks: VehicleMissionTask[]): VehicleMissionPlan => ({ version: 2, vehicle: 'ground', id: 'ground-route', frame: 'LOCAL_NED', altitude: 'ORIGIN_RELATIVE_DOWN', terrain: 'DECLARED_MODEL_SURFACE',
  origin: { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 }, fence: { radiusM: 20, minDownM: -.5, maxDownM: .5 }, rallyM: [0, 0, 0], power: { availableWh: 10, maxW: 100, reservePercent: 30 }, start, tasks: [{ id: start, kind: 'start', next: tasks[0]!.id }, ...tasks] })
const accepted = () => plan('begin', drive('first', 2, 'second'), drive('second', 6, 'park'), park(6))
const revised = () => plan('again', drive('around', 4, 'finish'), drive('finish', 8, 'new-park'), park(8, 'new-park'))

/** On its way to `second`, held at 2 m. */
function held(availableWh = 10) {
  const first = accepted(), engine = createVehicleMissionEngine({ ...first, power: { ...first.power, availableWh } })
  let now = 1000
  const step = (x: number, action?: VehicleMissionAction, change?: unknown, over: Partial<VehicleMissionObservation> = {}) => {
    const result = engine.step({ kind: 'simulation', nowMs: now, reference: '55:0,0,0,0,0', origin: accepted().origin, healthy: true, positionM: [x, 0, 0], velocityMps: [0, 0, 0], authority: 'autonomous', batteryPercent: 100, onGround: true, payloadAck: null, ...over }, action, change)
    now += 20
    return result
  }
  step(0, 'start')
  while (engine.snapshot().taskId !== 'second') step(2)
  expect(step(2, 'pause')).toMatchObject({ state: 'paused', taskId: 'second' })
  return { engine, step }
}

test('a held mission takes a new plan for the work ahead, waits for a resume and replays exactly', () => {
  const { engine, step } = held(), change = revised(), pausedAtMs = engine.snapshot().elapsedMs
  const taken = step(2, 'replan', change)
  expect(taken).toMatchObject({ state: 'paused', taskId: 'again', targetM: [2, 0, 0], reason: 'replan-accepted-awaiting-resume', revision: { count: 1, interruptedTaskId: 'second' }, elapsedMs: pausedAtMs + 20 })
  // The caller's copy no longer matters.
  change.tasks.length = 0
  expect(step(2)).toMatchObject({ state: 'paused', targetM: [2, 0, 0] })
  step(2, 'resume')
  expect(step(2)).toMatchObject({ state: 'running', taskId: 'around', targetM: [4, 0, 0] })
  while (engine.snapshot().taskId === 'around') step(4)
  while (engine.snapshot().state === 'running') step(8)
  expect(engine.snapshot()).toMatchObject({ state: 'completed', taskId: 'new-park' })

  const trace = engine.trace()
  expect(trace.version).toBe(4)
  expect(trace.plan).toEqual(accepted())
  expect(parseOwnedMissionTrace(JSON.stringify(trace))).toEqual(trace)
  const hidden = structuredClone(trace); hidden.version = 3
  expect(() => replayVehicleMission(hidden)).toThrow('version 4')
  const dropped = structuredClone(trace); delete dropped.rows.find(row => row.revision)!.revision
  expect(() => replayVehicleMission(dropped)).toThrow('requires a changed plan')
  const altered = structuredClone(trace); (altered.rows.find(row => row.revision)!.revision!.tasks[1] as { positionM: number[] }).positionM = [5, 0, 0]
  expect(() => replayVehicleMission(altered)).toThrow('mismatch')
  // Cut before the change it is an ordinary recording again, and version 4 alone claims a change that is not there.
  const count = trace.rows.findIndex(row => row.revision), before = trace.rows[count - 1]!.observation.nowMs
  for (const early of [checkpointVehicleMission(trace, before), replayOwnedMissionAt(trace, before).trace()]) expect([early.version, early.rows.length]).toEqual([2, count])
  expect(() => replayVehicleMission({ ...checkpointVehicleMission(trace, before), version: 4 })).toThrow('requires a changed plan')
  // A checkpoint taken after the change resumes the changed plan.
  const at = trace.rows.find(row => row.revision)!.observation, checkpoint = checkpointVehicleMission(trace, at.nowMs)
  expect(resumeVehicleMission(checkpoint, { ...at, nowMs: at.nowMs + 20 }).snapshot()).toMatchObject({ state: 'running', revision: { count: 1 } })
})

test('a refused plan changes nothing, and the first one can still finish', () => {
  const cases: [string, VehicleMissionPlan][] = [
    ['replan-scope-changed', { ...revised(), id: 'another-route' }],
    ['replan-scope-changed', { ...revised(), fence: { radiusM: 40, minDownM: -.5, maxDownM: .5 } }],
    ['replan-scope-changed', { ...revised(), power: { availableWh: 100, maxW: 100, reservePercent: 30 } }],
    ['replan-task-repeated', plan('again', drive('first', 2, 'second'), drive('second', 6, 'park'), park(6))],
    ['replan-task-redefined', plan('again', drive('second', 7, 'park'), park(6))],
    ['replan-task-redefined', plan('begin', drive('around', 4, 'park'), park(6))],
    ['replan-abort-task-refused', plan('again', drive('around', 4, 'stop-now'), { id: 'stop-now', kind: 'abort' })],
  ]
  for (const [reason, change] of cases) {
    const { engine, step } = held()
    expect({ reason: step(2, 'replan', change).reason, state: engine.snapshot().state, taskId: engine.snapshot().taskId }).toEqual({ reason, state: 'paused', taskId: 'second' })
    expect(engine.snapshot().revision).toBeUndefined()
    step(2, 'resume')
    while (engine.snapshot().state === 'running') step(6)
    expect(engine.snapshot().state).toBe('completed')
    expect(parseVehicleMissionTrace(JSON.stringify(engine.trace()))).toEqual(engine.trace())
  }
  // The interrupted task itself may be kept as it was.
  const { step } = held()
  expect(step(2, 'replan', plan('again', drive('around', 4, 'second'), drive('second', 6, 'park'), park(6))).reason).toBe('replan-accepted-awaiting-resume')
})

test('only a held mission with authority can be changed, and a malformed plan is never recorded', () => {
  const { engine, step } = held(), rows = engine.trace().rows.length
  expect(() => step(2, 'replan')).toThrow('exactly one')
  expect(() => step(2, 'pause', revised())).toThrow('exactly one')
  expect(() => step(2, 'replan', { ...revised(), tasks: [] })).toThrow('Invalid vehicle mission')
  expect(engine.trace().rows).toHaveLength(rows)
  step(2, 'resume')
  expect(step(2, 'replan', revised())).toMatchObject({ state: 'running', taskId: 'second', reason: 'replan-needs-a-paused-mission' })
  const lost = held()
  expect(lost.step(2, 'replan', revised(), { authority: 'manual' })).toMatchObject({ state: 'blocked', reason: 'authority-revoked' })
  expect(lost.step(2, 'replan', revised())).toMatchObject({ state: 'blocked', reason: 'authority-revoked' })
})

test('time and energy already spent count against the new plan', () => {
  // On its own this plan takes 179.92 s. With the 0.14 s already spent it passes the limit of 180 s.
  const long = plan('again', drive('leg-a', 4, 'leg-b', 60000), drive('leg-b', 6, 'leg-c', 60000), drive('leg-c', 8, 'new-park', 56900), park(8, 'new-park'))
  expect(held().step(2, 'replan', long).reason).toBe('replan-too-long')
  expect(held().step(2, 'replan', revised(), { batteryPercent: 41 }).reason).toBe('replan-energy-reserve')
  // This one needs 1.67 Wh and the small battery has 1.4 Wh above its reserve. The vehicle keeps holding.
  const small = held(2), greedy = plan('again', drive('leg-a', 4, 'new-park', 57000), park(4, 'new-park'))
  expect(small.step(2, 'replan', { ...greedy, power: { ...greedy.power, availableWh: 2 } })).toMatchObject({ state: 'paused', reason: 'replan-energy-reserve' })
  expect(parseVehicleMissionTrace(JSON.stringify(small.engine.trace()))).toEqual(small.engine.trace())
  // The deadline moves with the plan: 43.02 s of work, counted from the moment it was accepted.
  const { engine, step } = held()
  step(2, 'replan', revised())
  const acceptedAtMs = engine.snapshot().elapsedMs
  while (engine.snapshot().state === 'paused') step(2)
  expect(engine.snapshot()).toMatchObject({ state: 'blocked', reason: 'mission-endurance-exhausted', elapsedMs: acceptedAtMs + 43040 })
})

test('a mission can be changed eight times', () => {
  const { step } = held()
  for (let n = 1; n <= 8; n++) expect(step(2, 'replan', plan(`again-${n}`, drive(`leg-${n}`, 4, `park-${n}`), park(4, `park-${n}`)))).toMatchObject({ reason: 'replan-accepted-awaiting-resume', revision: { count: n } })
  expect(step(2, 'replan', revised()).reason).toBe('replan-limit-reached')
})

test('a carrier that was sent around replays from its own recording', () => {
  const { trace, mission } = simulateCarrierCrossing({ scenario: 'crossing-rerouted' }).yielding
  expect(trace.version).toBe(4)
  expect(replayVehicleMission(trace).snapshot()).toEqual(mission)
}, 60000)

test('an abort right after a change in the air still lands at the declared alternate', () => {
  const near = { acceptanceM: .2, maxArrivalSpeedMps: .18, settleMs: 100, timeoutMs: 20000 }
  const alternate: VehicleMissionTask[] = [{ id: 'alternate', kind: 'waypoint', positionM: [-2, 0, -1], ...near, next: 'alternate-land' }, { id: 'alternate-land', kind: 'land', positionM: [-2, 0, 0], ...near }]
  const land: VehicleMissionTask = { id: 'land', kind: 'land', positionM: [4, 0, 0], ...near }
  const air = (start: string, ...tasks: VehicleMissionTask[]): VehicleMissionPlan => ({ ...plan(start, ...tasks), vehicle: 'quadcopter', fence: { radiusM: 20, minDownM: -5, maxDownM: 0 }, rallyM: [0, 0, -1], power: { availableWh: 40, maxW: 600, reservePercent: 30 } })
  const go = (id: string, x: number, onFailure?: string): VehicleMissionTask => ({ id, kind: 'waypoint', positionM: [x, 0, -1], ...near, next: 'land', ...(onFailure ? { onFailure } : {}) })
  for (const onFailure of ['alternate', undefined]) {
    const engine = createVehicleMissionEngine(air('begin', { id: 'up', kind: 'takeoff', positionM: [0, 0, -1], ...near, next: 'cross' }, go('cross', 4, 'alternate'), land, ...alternate))
    let now = 1000
    const step = (z: number, action?: VehicleMissionAction, change?: unknown) => engine.step({ kind: 'simulation', nowMs: now += 20, reference: '55:0,0,0,0,0', origin: accepted().origin, healthy: true, positionM: [0, 0, z], velocityMps: [0, 0, 0], authority: 'autonomous', batteryPercent: 100, onGround: z === 0, payloadAck: null }, action, change)
    step(0, 'start')
    while (engine.snapshot().taskId !== 'cross') step(-1)
    step(-1, 'pause')
    expect(step(-1, 'replan', air('detour', go('around', 3, onFailure), land, ...(onFailure ? alternate : [])))).toMatchObject({ state: 'paused', taskId: 'detour', reason: 'replan-accepted-awaiting-resume' })
    const aborted = step(-1, 'abort')
    if (onFailure) expect(aborted).toMatchObject({ state: 'running', taskId: 'alternate', reason: 'waypoint-diversion', diversion: { failedTaskId: 'around', cause: 'abort', landingTaskId: 'alternate-land' } })
    else expect(aborted).toMatchObject({ state: 'aborted', reason: 'operator-abort' })
    expect(replayVehicleMission(engine.trace())).toBeDefined()
  }
})
