import { expect, test } from 'bun:test'
import type { CarrierReport, OwnCarrierState } from '../../resources/functions/drone/cargo/traffic'
import type { VehicleMissionObservation, VehicleMissionPlan } from '../../resources/functions/drone/vehicles/types'
import { carrierCrossing, carrierCrossingScenarios, carrierCrossingSummary, simulateCarrierCrossing } from '../../resources/functions/drone/cargo/crossing'
import { createCarrierTraffic, legDistanceM } from '../../resources/functions/drone/cargo/traffic'
import { createVehicleMissionEngine, parseVehicleMissionTrace, validateVehicleMission } from '../../resources/functions/drone/missions/vehicle'
import { multirotorMission } from '../../resources/functions/drone/vehicles/multirotor/profile'

const report = (over: Partial<CarrierReport> = {}): CarrierReport => ({ version: 1, evidence: 'modeled-carrier-report-v1', carrierId: 'a', reference: '1:0', sequence: 1, capturedAtMs: 1000, positionM: [-5, 0, -1], velocityMps: [0, 0, 0], targetM: [5, 0, -1], positionSigmaM: 0, finished: false, ...over })
const own = (over: Partial<OwnCarrierState> = {}): OwnCarrierState => ({ nowMs: 1000, positionM: [0, -5, -1], velocityMps: [0, 0, 0], targetM: [0, 5, -1], positionSigmaM: 0, missionState: 'running', enRoute: true, ...over })
const rule = () => createCarrierTraffic({ ownId: 'b', otherId: 'a', protectedM: 1.5 })

test('leg distance matches a dense search over both legs, crossing or not', () => {
  let seed = 7
  const draw = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 * 10 - 5 }
  for (let n = 0; n < 40; n++) {
    const [a, b, c, d] = [0, 1, 2, 3].map(() => [draw(), draw()] as const) as [readonly [number, number], readonly [number, number], readonly [number, number], readonly [number, number]]
    let least = Infinity
    for (let i = 0; i <= 200; i++) {
      for (let j = 0; j <= 200; j++) least = Math.min(least, Math.hypot(a[0] + (b[0] - a[0]) * i / 200 - c[0] - (d[0] - c[0]) * j / 200, a[1] + (b[1] - a[1]) * i / 200 - c[1] - (d[1] - c[1]) * j / 200))
    }
    const exact = legDistanceM(a, b, c, d)
    expect(exact).toBeLessThanOrEqual(least + 1e-9)
    expect(least - exact).toBeLessThan(0.08)
  }
  expect(legDistanceM([0, 0], [0, 0], [3, 4], [3, 4])).toBe(5)
  expect(legDistanceM([-1, 0], [1, 0], [0, -1], [0, 1])).toBe(0)
})

test('the yielding carrier holds without a report, holds for a crossing leg and continues once it has stayed clear', () => {
  const t = rule()
  expect(t.decide(own())).toBe('pause')
  expect(t.snapshot().state).toBe('unknown')
  expect(t.ingest(report(), 1040)).toBe(true)
  expect(t.decide(own({ nowMs: 1040, missionState: 'paused' }))).toBeUndefined()
  expect(t.snapshot().state).toBe('conflict')
  // The other carrier is past the middle, so its remaining leg no longer comes near.
  for (let k = 2; k <= 12; k++) {
    t.ingest(report({ sequence: k, capturedAtMs: 1000 + k * 100, positionM: [3, 0, -1] }), 1000 + k * 100)
    expect(t.decide(own({ nowMs: 1000 + k * 100, missionState: 'paused' }))).toBe(k === 12 ? 'resume' : undefined)
  }
})

test('a carrier already inside the crossing path leaves it instead of stopping there', () => {
  const t = rule()
  t.ingest(report(), 1000)
  expect(t.decide(own({ positionM: [0, -1, -1] }))).toBeUndefined()
  expect(t.snapshot().state).toBe('leaving')
  // Too fast to stop short of the path counts as inside it.
  const fast = rule()
  fast.ingest(report(), 1000)
  expect(fast.decide(own({ positionM: [0, -3, -1], velocityMps: [0, 2.5, 0] }))).toBeUndefined()
  const slow = rule()
  slow.ingest(report(), 1000)
  expect(slow.decide(own({ positionM: [0, -3, -1], velocityMps: [0, 0.5, 0] }))).toBe('pause')
})

test('uncertainty and report age widen the distance, and a stale report stops counting as clear', () => {
  const near = { positionM: [0, -1.6, -1] as [number, number, number], targetM: [0, -5, -1] as [number, number, number] }
  const sure = rule()
  sure.ingest(report(), 1000)
  expect(sure.decide(own(near))).toBeUndefined()
  expect(sure.snapshot().state).toBe('clear')
  const unsure = rule()
  unsure.ingest(report({ positionSigmaM: 0.3 }), 1000)
  unsure.decide(own(near))
  expect(unsure.snapshot().state).not.toBe('clear')
  const stale = rule()
  stale.ingest(report({ positionM: [5, 0, -1] }), 1000)
  expect(stale.decide(own())).toBeUndefined()
  expect(stale.decide(own({ nowMs: 1501 }))).toBe('pause')
  // A carrier that finished on the ground stays where it reported.
  const parked = rule()
  parked.ingest(report({ positionM: [5, 0, 0], targetM: [5, 0, 0], finished: true }), 1000)
  expect(parked.decide(own({ nowMs: 60000 }))).toBeUndefined()
  expect(parked.snapshot().state).toBe('clear')
})

test('reports from another carrier, out of order, from the future or malformed are refused', () => {
  const t = rule()
  expect(t.ingest(report({ sequence: 5 }), 1000)).toBe(true)
  for (const bad of [report({ sequence: 5, capturedAtMs: 1100 }), report({ sequence: 6 }), report({ sequence: 6, capturedAtMs: 900 }), report({ sequence: 6, capturedAtMs: 3000 }), report({ carrierId: 'c', sequence: 6, capturedAtMs: 1100 }), report({ sequence: 6, capturedAtMs: 1100, positionM: [Number.NaN, 0, 0] }), report({ sequence: 6, capturedAtMs: 1100, positionSigmaM: -1 }), null, {}]) expect(t.ingest(bad, 2000)).toBe(false)
  // A restarted carrier counts from one again, on the same clock.
  expect(t.ingest(report({ reference: '2:0', sequence: 1, capturedAtMs: 1200 }), 2000)).toBe(true)
  for (const options of [{ ownId: 'a', otherId: 'a', protectedM: 1.5 }, { ownId: 'b', otherId: 'a', protectedM: 0 }, { ownId: 'b', otherId: 'a', protectedM: 1.5, holdLimitMs: 1.5 }]) expect(() => createCarrierTraffic(options)).toThrow()
  expect(() => t.decide(own({ positionM: [Number.NaN, 0, 0] }))).toThrow()
})

test('the rule gives up its hold at the limit and never resumes a pause it did not start', () => {
  const t = createCarrierTraffic({ ownId: 'b', otherId: 'a', protectedM: 1.5, holdLimitMs: 2000 })
  expect(t.decide(own())).toBe('pause')
  expect(t.decide(own({ nowMs: 2980, missionState: 'paused' }))).toBeUndefined()
  expect(t.decide(own({ nowMs: 3000, missionState: 'paused' }))).toBe('abort')
  expect(t.decide(own({ nowMs: 3020 }))).toBeUndefined()
  // A path that turned clear just before the limit is flown, not given up.
  const late = createCarrierTraffic({ ownId: 'b', otherId: 'a', protectedM: 1.5, holdLimitMs: 2000 }), actions: (string | undefined)[] = []
  expect(late.decide(own())).toBe('pause')
  for (let nowMs = 2500; nowMs <= 3600; nowMs += 100) {
    late.ingest(report({ sequence: nowMs / 100, capturedAtMs: nowMs, positionM: [5, 0, -1], velocityMps: [0, 0, 0], targetM: [5, 0, -1] }), nowMs)
    actions.push(late.decide(own({ nowMs, missionState: 'paused' })))
  }
  expect(actions.filter(Boolean)).toEqual(['resume'])
  const operator = rule()
  for (let nowMs = 1000; nowMs <= 4000; nowMs += 100) {
    operator.ingest(report({ sequence: nowMs / 100, capturedAtMs: nowMs, positionM: [5, 0, -1] }), nowMs)
    expect(operator.decide(own({ nowMs, missionState: 'paused' }))).toBeUndefined()
  }
})

function divertingPlan(): VehicleMissionPlan {
  const plan = multirotorMission(), spatial = { acceptanceM: .2, maxArrivalSpeedMps: .18, settleMs: 200, timeoutMs: 5000 }
  const visit = plan.tasks[2]!
  if (visit.kind !== 'waypoint') throw new Error('fixture')
  visit.onFailure = 'alternate-approach'; visit.timeoutMs = 5000
  plan.tasks.push({ id: 'alternate-approach', kind: 'waypoint', positionM: [-2, 0, -1], ...spatial, next: 'alternate-land' }, { id: 'alternate-land', kind: 'land', positionM: [-2, 0, 0], ...spatial })
  return plan
}
const observe = (nowMs: number, positionM: [number, number, number], onGround = false): VehicleMissionObservation => ({ kind: 'simulation', nowMs, reference: '1:0,0,0,0,0', origin: { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 }, healthy: true, positionM, velocityMps: [0, 0, 0], authority: 'autonomous', batteryPercent: 98, onGround, payloadAck: null })

test('a failed or aborted quadcopter waypoint lands at its declared alternate and replays', () => {
  for (const cause of ['timeout', 'abort'] as const) {
    const engine = createVehicleMissionEngine(divertingPlan())
    let now = 600
    const step = (p: [number, number, number], action?: 'start' | 'pause' | 'abort', onGround = false) => { const r = engine.step(observe(now, p, onGround), action); now += 20; return r }
    step([0, 0, -.1], 'start', true)
    while (engine.snapshot().taskId !== 'visit') step([0, 0, -1])
    if (cause === 'abort') { expect(step([1, 0, -1], 'pause').state).toBe('paused'); step([1, 0, -1], 'abort') }
    else for (let k = 0; k < 260 && engine.snapshot().taskId === 'visit'; k++) step([1, 0, -1])
    expect(engine.snapshot()).toMatchObject({ state: 'running', taskId: 'alternate-approach', targetM: [-2, 0, -1], diversion: { failedTaskId: 'visit', cause, landingTaskId: 'alternate-land' } })
    // Aborting again must not stop the motors on the way down.
    if (cause === 'abort') expect(step([0, 0, -1], 'abort')).toMatchObject({ state: 'running', taskId: 'alternate-approach' })
    while (engine.snapshot().taskId !== 'alternate-land') step([-2, 0, -1])
    while (engine.snapshot().state === 'running') step([-2, 0, 0], undefined, true)
    expect(engine.snapshot()).toMatchObject(cause === 'timeout' ? { state: 'completed', reason: 'diversion-landed' } : { state: 'aborted', reason: 'abort-landed' })
    expect(parseVehicleMissionTrace(JSON.stringify(engine.trace()))).toEqual(engine.trace())
  }
})

test('alternates must be an approach above their own landing and count toward the budget', () => {
  const base = multirotorMission(), plan = divertingPlan()
  expect(validateVehicleMission(plan).plan).toEqual(plan)
  // Two waypoints and the alternate landing after a full-length visit are on one path.
  expect(validateVehicleMission(plan).worstCaseMs).toBeGreaterThan(20000 + 5000 + 5000 + 5000)
  const broken: ((p: VehicleMissionPlan) => void)[] = [
    p => { (p.tasks[2] as { onFailure: string }).onFailure = 'visit' },
    p => { (p.tasks[2] as { onFailure: string }).onFailure = 'land' },
    p => { (p.tasks[2] as { onFailure: string }).onFailure = 'nowhere' },
    p => { (p.tasks[6] as { positionM: number[] }).positionM = [-3, 0, 0] },
    p => { (p.tasks[5] as { positionM: number[] }).positionM = [-2, 0, 0] },
    p => { (p.tasks[5] as { onFailure?: string }).onFailure = 'alternate-approach' },
    p => { (p.tasks[1] as { next: string }).next = 'alternate-approach' },
  ]
  for (const damage of broken) { const p = structuredClone(plan); damage(p); expect(() => validateVehicleMission(p)).toThrow() }
  // Without an alternate an abort still releases the mission at once.
  const engine = createVehicleMissionEngine(base)
  engine.step(observe(600, [0, 0, -.1], true), 'start')
  expect(engine.step(observe(620, [0, 0, -1]), 'abort')).toMatchObject({ state: 'aborted', targetM: null })
})

test('two carriers stay apart in every managed case and nearly touch without the rule', () => {
  const landed = { crossed: [0, 5], alternate: [0, -7] } as const
  const expected = {
    'nominal': { status: 'completed', at: landed.crossed, yielding: 'completed' },
    'unmanaged': { status: 'unqualified', at: landed.crossed, yielding: 'completed' },
    'report-gap': { status: 'completed', at: landed.crossed, yielding: 'completed' },
    'reports-lost': { status: 'unqualified', at: landed.alternate, yielding: 'blocked' },
    'crossing-blocked': { status: 'unqualified', at: landed.alternate, yielding: 'blocked' },
    'crossing-rerouted': { status: 'completed', at: landed.crossed, yielding: 'completed' },
    'priority-carrier-lost': { status: 'unqualified', at: landed.alternate, yielding: 'blocked' },
  } as const
  for (const scenario of carrierCrossingScenarios) {
    const run = carrierCrossingSummary(simulateCarrierCrossing({ scenario })), want = expected[scenario], end = run.yielding.finalPositionM
    expect({ scenario, status: run.status, yielding: run.yielding.status }).toEqual({ scenario, status: want.status, yielding: want.yielding })
    expect(Math.hypot(end[0] - want.at[0], end[1] - want.at[1])).toBeLessThan(0.3)
    expect(end[2]).toBeCloseTo(-0.1, 6)
    if (scenario === 'unmanaged') { expect(run.separated).toBe(false); expect(run.nearest.distanceM).toBeLessThan(0.2) }
    else expect(run.nearest.distanceM).toBeGreaterThan(carrierCrossing.protectedM * 2)
    if (want.yielding === 'blocked') expect(run.yielding).toMatchObject({ reason: 'abort-landed', diversion: { failedTaskId: 'cross', cause: 'abort' } })
    if (scenario === 'crossing-rerouted') {
      const revised = run.yielding.revision!, blocked = run.priority.transitions.find(t => t.state === 'paused')!
      expect(revised).toMatchObject({ count: 1, interruptedTaskId: 'cross' })
      // It left before the other carrier moved on, and before its own hold would have run out.
      expect(revised.acceptedAtMs).toBeGreaterThan(blocked.atMs + carrierCrossing.rerouteAfterMs - 200)
      expect(run.yielding.transitions.find(t => t.taskId === 'land')!.atMs).toBeLessThan(blocked.atMs + carrierCrossing.blockedForMs)
      expect(run.yielding.diversion).toBeNull()
    }
    else expect(run.yielding.revision).toBeUndefined()
    if (scenario === 'report-gap') {
      expect(run.reports.lost).toBeGreaterThan(0)
      // Nothing said the way was clear during the gap, so it waited for the reports to return.
      expect(run.traffic.events.find(e => e.action === 'resume')!.atMs).toBeGreaterThan(carrierCrossing.gapUntilMs)
    }
  }
  expect(() => simulateCarrierCrossing({ scenario: 'swarm' as never })).toThrow()
}, 120000)

test('a held carrier plans round one that stands still, and only then', () => {
  const stop: [number, number, number] = [0, 5, -1], options = { stillForMs: 3000, marginM: 0.5, areaRadiusM: 11 }
  /** Holds from 1 s on, with a report every 100 ms, and asks for a way round at `untilMs`. */
  function held(untilMs: number, change: (nowMs: number) => Partial<CarrierReport> | null = () => ({}), at: Partial<OwnCarrierState> = {}) {
    const t = createCarrierTraffic({ ownId: 'b', otherId: 'a', protectedM: 1.5, holdLimitMs: 60000 })
    let last = own(at)
    for (let nowMs = 1000; nowMs <= untilMs; nowMs += 100) {
      const over = change(nowMs)
      if (over) t.ingest(report({ sequence: nowMs / 100, capturedAtMs: nowMs, positionM: [0, 0, -1], targetM: [0, 0, -1], ...over }), nowMs)
      last = own({ nowMs, missionState: nowMs === 1000 ? 'running' : 'paused', ...at })
      t.decide(last)
    }
    return { t, last }
  }
  const { t, last } = held(4000), legs = t.wayRound(last, [stop, [0, -5, -1]], options)!
  expect(legs).toHaveLength(2)
  expect(legs[0]!.at(-1)).toEqual(stop)
  expect(legs[1]!.at(-1)).toEqual([0, -5, -1])
  const route = [last.positionM, ...legs.flat()]
  for (let i = 1; i < route.length; i++) expect(legDistanceM([route[i - 1]![0], route[i - 1]![1]], [route[i]![0], route[i]![1]], [0, 0], [0, 0])).toBeGreaterThanOrEqual(2 - 1e-9)
  // Not still for long enough, still moving, about to move, or silent for a while in between.
  const refused = (r: ReturnType<typeof held>) => expect(r.t.wayRound(r.last, [stop], options)).toBeNull()
  refused(held(3900))
  refused(held(4000, () => ({ velocityMps: [0.3, 0, 0] })))
  refused(held(4000, () => ({ targetM: [5, 0, -1] })))
  refused(held(4000, nowMs => nowMs > 2000 && nowMs < 3000 ? null : {}))
  refused(held(4000, nowMs => ({ positionM: [0, nowMs < 3000 ? 0 : 0.5, -1], targetM: [0, nowMs < 3000 ? 0 : 0.5, -1] })))
  // No room at the start, at the stop, or inside the area.
  refused(held(4000, () => ({}), { positionM: [0, -1.8, -1], grounded: true }))
  expect(t.wayRound(last, [[0, 1.8, -1]], options)).toBeNull()
  expect(t.wayRound(last, [stop], { ...options, marginM: 3.48, areaRadiusM: 5.1 })).toBeNull()
  // One in the air can have stopped inside the margin. It may still leave, never closer than it already is.
  const near = held(4000, () => ({}), { positionM: [0, -1.8, -1] }), away = near.t.wayRound(near.last, [stop], options)![0]!
  expect(legDistanceM([0, -1.8], [away[0]![0], away[0]![1]], [0, 0], [0, 0])).toBeGreaterThanOrEqual(1.8 - 1e-9)
  for (let i = 1; i < away.length; i++) expect(legDistanceM([away[i - 1]![0], away[i - 1]![1]], [away[i]![0], away[i]![1]], [0, 0], [0, 0])).toBeGreaterThanOrEqual(2 - 1e-9)
  // It plans only for a hold this rule started.
  expect(t.wayRound({ ...last, missionState: 'running' }, [stop], options)).toBeNull()
  for (const bad of [{ ...options, stillForMs: 100 }, { ...options, marginM: -1 }, { ...options, areaRadiusM: Number.NaN }]) expect(() => t.wayRound(last, [stop], bad)).toThrow()
  expect(() => t.wayRound(last, [], options)).toThrow()
})

test('a carrier on the ground waits even beside the other path, where a flying one would leave', () => {
  const report: CarrierReport = { version: 1, evidence: 'modeled-carrier-report-v1', carrierId: 'a', reference: 'boot-1', sequence: 1, capturedAtMs: 1000, positionM: [0, 0, -1], velocityMps: [0, 0, 0], targetM: [10, 0, -1], positionSigmaM: 0, finished: false }
  const own: OwnCarrierState = { nowMs: 1000, positionM: [5, 1, 0], velocityMps: [0, 0, 0], targetM: [5, 9, -1], positionSigmaM: 0, missionState: 'running', enRoute: true }
  const decide = (grounded: boolean) => { const traffic = createCarrierTraffic({ ownId: 'b', otherId: 'a', protectedM: 2 }); expect(traffic.ingest(report, 1000)).toBe(true); return [traffic.decide({ ...own, grounded }), traffic.snapshot().state] }
  expect(decide(false)).toEqual([undefined, 'leaving'])
  expect(decide(true)).toEqual(['pause', 'conflict'])
})
