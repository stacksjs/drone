import { expect, test } from 'bun:test'
import { createMissionEngine } from '../../resources/functions/drone/missions/engine'
import { exampleMission } from '../../resources/functions/drone/missions/plan'
import { patrolProfiles, simulatePatrol } from '../../resources/functions/drone/navigation/patrol'
import { planNavigationPath } from '../../resources/functions/drone/navigation/planner'
import { createPatrolRecording, replayPatrolRecording } from '../../resources/functions/drone/navigation/recording'
import { createNavigationOccurrenceSession } from '../../resources/functions/drone/navigation/runtime'
import { createWeatherDomain, weatherModel } from '../../resources/functions/drone/navigation/weather'

const anchor = 1767225600000
const decisions = [
  { kind: 'flight', id: 'first', atMs: 2000, dueUtcMs: anchor, decision: 'approve' },
  { kind: 'flight', id: 'second', atMs: 60000, dueUtcMs: anchor + 60000, decision: 'approve' },
]
const patrol = (profile: string) => simulatePatrol({ profile, unsignedLocalReview: true, enableCharge: false, decisions })
function weatherAt(profile: Parameters<typeof createWeatherDomain>[0], untilMs: number) {
  const weather = createWeatherDomain(profile)
  for (let at = 0; at <= untilMs; at += 4) { weather.tick(at); if (at % 20 === 0) weather.observe(at) }
  return weather
}

test('launch needs fresh settled weather, and a longer clear spell after a limit was exceeded', () => {
  expect(weatherAt('calm', 80).launchReason(80)).toBe('weather-unavailable')
  expect(weatherAt('calm', 1580).launchReason(1580)).toBe('weather-not-settled')
  const calm = weatherAt('calm', 1600)
  expect(calm.launchReason(1600)).toBe('')
  // The newest sample was captured at 1500 ms.
  expect(calm.launchReason(1500 + weatherModel.ageMs - weatherModel.uncertaintyMs)).toBe('')
  expect(calm.launchReason(1500 + weatherModel.ageMs)).toBe('weather-unavailable')
  expect(weatherAt('shower', 20_000).launchReason(20_000)).toBe('weather-limit-exceeded')
  // Rain ends at 30 s, so the ten second spell completes with the 40 s sample.
  expect(weatherAt('shower', 40_080).launchReason(40_080)).toBe('weather-not-settled')
  expect(weatherAt('shower', 40_100).launchReason(40_100)).toBe('')
  const replayed = weatherAt('replayed', 30_000)
  expect(replayed.snapshot().latch).toBe('weather-replayed')
  expect(replayed.launchReason(30_000)).toBe('weather-recovery-required')
  expect(() => createWeatherDomain('unknown' as 'calm')).toThrow(TypeError)
})

test('fair weather completes both reviewed flights', () => {
  const result = patrol('fair-weather')
  expect(result.status).toBe('completed')
  expect(result.flights.map(flight => [flight.state, flight.earlyReturn])).toEqual([['completed', null], ['completed', null]])
  expect(result.flights.every(flight => flight.contactVerifiedAtMs !== null)).toBe(true)
}, 30_000)

test('a shower turns the first flight back and only the second explicit review flies again', () => {
  const result = patrol('shower')
  expect(result.flights[0]).toMatchObject({ state: 'completed', earlyReturn: { atMs: 15_100, taskId: 'survey', reason: 'weather-limit-exceeded' } })
  expect(result.flights[0]!.contactVerifiedAtMs).not.toBeNull()
  // Landing safely does not turn a shortened route into a completed patrol.
  expect(result.decisions[0]).toMatchObject({ fulfilled: false, fulfillmentReason: 'patrol-returned-early' })
  expect(result.decisions[1]!.fulfilled).toBe(true)
  expect(result.counts).toMatchObject({ flightRequests: 2, armsAccepted: 2 })
  const once = simulatePatrol({ profile: 'shower', unsignedLocalReview: true, enableCharge: false, decisions: decisions.slice(0, 1) })
  expect(once.counts).toMatchObject({ flightRequests: 1, armsAccepted: 1 })
  expect(once.recurrence.slots[1]!.state).toBe('missed')
}, 30_000)

test('a front that lands but cannot dock, and a squall beyond control, both refuse the next launch', () => {
  const front = patrol('front')
  expect(front.flights[0]).toMatchObject({ state: 'completed', contactVerifiedAtMs: null, earlyReturn: { reason: 'weather-limit-exceeded' } })
  expect(front.decisions[1]).toMatchObject({ requestOutcome: 'refused', reason: 'contact-recovery-required' })
  const squall = patrol('squall')
  expect(squall.flights[0]!.state).toBe('blocked')
  expect(squall.decisions[1]).toMatchObject({ requestOutcome: 'refused', reason: 'recovery-required' })
  for (const result of [front, squall]) {
    expect(result.status).toBe('failed')
    expect(result.counts.armsAccepted).toBe(1)
  }
}, 30_000)

test('high wind never arms, and lost or replayed weather returns the flight and holds the next', () => {
  const wind = patrol('high-wind')
  expect(wind.counts).toMatchObject({ flightRequests: 2, armsAccepted: 0 })
  expect(wind.decisions.map(decision => decision.reason)).toEqual(['weather-limit-exceeded', 'weather-limit-exceeded'])
  for (const [profile, reason] of [['station-loss', 'weather-unavailable'], ['weather-replay', 'weather-recovery-required']] as const) {
    const result = patrol(profile)
    expect(result.flights[0]).toMatchObject({ state: 'completed', earlyReturn: { reason } })
    expect(result.decisions[1]).toMatchObject({ requestOutcome: 'refused', reason })
    expect(result.counts.armsAccepted).toBe(1)
  }
}, 40_000)

test('a dock that never closes or belongs to another pad keeps the next approved launch on the ground', () => {
  for (const profile of ['dock-missing', 'dock-wrong-pad']) {
    const result = patrol(profile)
    expect(result.flights[0]).toMatchObject({ state: 'completed', contactVerifiedAtMs: null })
    expect(result.decisions[1]).toMatchObject({ requestOutcome: 'refused', reason: 'contact-recovery-required' })
    expect(result.counts.armsAccepted).toBe(1)
    expect('weather' in result).toBe(false)
  }
}, 30_000)

test('weather is checked again when the approved launch is about to arm', () => {
  const session = createNavigationOccurrenceSession({ contact: 'nominal', weather: 'shower' })
  // At 15.080 s the last delivered sample is still clear. Rain is delivered at 15.100 s.
  session.advanceTo(15_080)
  expect(session.requestOccurrence({ id: 'late', issuedAtMs: 15_080, decision: 'approve' }).state).toBe('queued')
  const result = session.advanceTo(15_100)
  expect(result.occurrences[0]).toMatchObject({ state: 'refused', reason: 'weather-limit-exceeded' })
  expect(result.counts.armAccepted).toBe(0)
})

test('host loss freezes weather decisions while the output lease expires', () => {
  const session = createNavigationOccurrenceSession({ contact: 'nominal', weather: 'shower' })
  session.advanceTo(2000)
  session.requestOccurrence({ id: 'first', issuedAtMs: 2000, decision: 'approve' })
  session.advanceTo(14_000)
  const before = session.stopHost()
  const after = session.advanceTo(17_000)
  expect(after.weather).toEqual(before.weather)
  expect(after.occurrences[0]!.earlyReturn).toBeNull()
  expect(after.board.motorsN).toEqual([0, 0, 0, 0])
})

test('return enters the only return task, continues a landing and refuses a plan without one', () => {
  const plan = exampleMission()
  const base = { kind: 'simulation' as const, reference: '55:0,0,0,0,0', origin: plan.origin, healthy: true, velocityMps: [0, 0, 0] as [number, number, number], authority: 'autonomous' as const, batteryPercent: 100 }
  const without = createMissionEngine({ ...plan, tasks: [{ id: 'takeoff', kind: 'takeoff', positionM: [0, 0, -1], timeoutMs: 12000, next: 'land' }, { id: 'land', kind: 'land', positionM: [0, 0, 0], timeoutMs: 12000 }] })
  without.step({ ...base, nowMs: 0, positionM: [0, 0, 0], onGround: true }, 'start')
  expect(() => without.step({ ...base, nowMs: 20, positionM: [0, 0, 0], onGround: true }, 'return')).toThrow('no single return task')
  expect(without.step({ ...base, nowMs: 20, positionM: [0, 0, 0], onGround: true }).state).toBe('running')
  const mission = createMissionEngine(plan)
  mission.step({ ...base, nowMs: 0, positionM: [0, 0, 0], onGround: true }, 'start')
  mission.step({ ...base, nowMs: 20, positionM: [0, 0, -0.5], onGround: false }, 'pause')
  const returning = mission.step({ ...base, nowMs: 40, positionM: [0, 0, -0.5], onGround: false }, 'return')
  expect(returning).toMatchObject({ state: 'running', reason: 'operator-return' })
  expect(plan.tasks.find(task => task.id === returning.taskId)!.kind).toBe('return')
  expect(mission.step({ ...base, nowMs: 60, positionM: [0, 0, -0.5], onGround: false }, 'return').taskId).toBe(returning.taskId)
})

test('a vehicle pushed inside the planning margin can leave without passing closer', () => {
  const map = { version: 1 as const, evidence: 'modeled-range' as const, sequence: 1, reference: 'one', capturedAtMs: 0, receivedAtMs: 60, latencyMs: 60, clockUncertaintyMs: 1, uncertaintyM: 0.09, coverage: { centerM: [0, 0, -1] as [number, number, number], radiusM: 8 }, obstacles: [{ id: 'post', northM: 2.5, eastM: 0, radiusM: 0.25 }], terrain: { northSlope: 0, eastSlope: 0, downAtOriginM: 0 }, landing: null }
  const request = { map, startM: [3.6, -1.4, -1.2] as [number, number, number], goalM: [0, 0, -1.2] as [number, number, number], fenceRadiusM: 12, minDownM: -5, marginM: 1.89 }
  expect(planNavigationPath(request)).toBeNull()
  const route = planNavigationPath({ ...request, startMarginM: 1.2 })!
  const distance = ([north, east]: number[]) => Math.hypot(north! - 2.5, east!), start = distance(route[0]!)
  for (let i = 0; i <= 100; i++) expect(distance(route[0]!.map((n, axis) => n + (route[1]![axis]! - n) * i / 100))).toBeGreaterThanOrEqual(start - 1e-6)
  expect(route.slice(1).every(point => distance(point) >= 2.14)).toBe(true)
  expect(planNavigationPath({ ...request, startMarginM: 1.7 })).toBeNull()
})

test('weather cases replay from their recordings and unknown cases are refused', () => {
  const bundle = createPatrolRecording({ profile: 'high-wind', unsignedLocalReview: true, enableCharge: false, decisions })
  const { recording, summaryJson } = bundle
  expect(replayPatrolRecording(bundle, { unsignedLocalReview: true, enableCharge: false }).verified).toBe(true)
  expect(JSON.parse(summaryJson).weather.launchReason).toBe('weather-limit-exceeded')
  expect(recording.input.profile).toBe('high-wind')
  expect(patrolProfiles).toHaveLength(11)
  for (const profile of ['toString', 'calm', '']) expect(() => simulatePatrol({ profile })).toThrow('Invalid patrol input')
}, 30_000)
