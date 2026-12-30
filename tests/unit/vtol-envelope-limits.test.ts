import { expect, test } from 'bun:test'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'
import { replayVehicleMission, validateVehicleMission, vtolCruiseStepM } from '../../resources/functions/drone/missions/vehicle'
import { vtolEnvelope, vtolEnvelopeLimit, vtolEnvelopeReasons } from '../../resources/functions/drone/vehicles/vtol/flight-controller'
import { createVtolTransitionProfile } from '../../resources/functions/drone/vehicles/vtol/transition-profile'

const inside = { unexpectedContact: false, airspeedMps: 12, rollRad: 0, pitchRad: 0, alphaRad: 0, betaRad: 0, altitudeErrorM: 0 }
const limits = [
  ['airspeedMps', vtolEnvelope.airspeedMps, 'vtol-envelope-airspeed'], ['rollRad', vtolEnvelope.rollRad, 'vtol-envelope-roll'],
  ['pitchRad', vtolEnvelope.pitchRad, 'vtol-envelope-pitch'], ['alphaRad', vtolEnvelope.alphaRad, 'vtol-envelope-angle-of-attack'],
  ['betaRad', vtolEnvelope.betaRad, 'vtol-envelope-sideslip'], ['altitudeErrorM', vtolEnvelope.altitudeErrorM, 'vtol-envelope-altitude'],
] as const

test('each limit is inclusive, acts on both signs and names itself', () => {
  expect(vtolEnvelopeLimit(inside)).toBeNull()
  for (const [field, limit, reason] of limits) for (const sign of field === 'airspeedMps' ? [1] : [1, -1]) {
    expect(vtolEnvelopeLimit({ ...inside, [field]: sign * limit })).toBeNull()
    expect(vtolEnvelopeLimit({ ...inside, [field]: sign * limit * 1.001 })).toBe(reason)
  }
  expect(vtolEnvelopeLimit({ ...inside, unexpectedContact: true })).toBe('vtol-envelope-contact')
  expect(new Set([...limits.map(row => row[2]), 'vtol-envelope-contact'])).toEqual(new Set(vtolEnvelopeReasons))
})

test('airflow angles are ignored at low airspeed and simultaneous excesses keep one fixed reason', () => {
  expect(vtolEnvelopeLimit({ ...inside, airspeedMps: vtolEnvelope.airflowMps, alphaRad: 1, betaRad: 1 })).toBeNull()
  const all = { unexpectedContact: true, airspeedMps: 30, rollRad: 1, pitchRad: 1, alphaRad: 1, betaRad: 1, altitudeErrorM: 9 }
  expect(vtolEnvelopeLimit(all)).toBe('vtol-envelope-contact')
  expect(vtolEnvelopeLimit({ ...all, unexpectedContact: false })).toBe('vtol-envelope-airspeed')
})

/** 29 percent left: below the mission's 30 percent reserve, still above the supervisor's 25 percent floor. */
const reserveCrossedWh = 71
const electrical = (observedFromMs = Infinity) => {
  const profile = createVtolTransitionProfile({ electrical: true }), factory = profile.createSession
  for (const task of profile.mission.tasks) if (task.kind === 'vtol-mode' && task.id === 'front') task.onFailure = 'recover-hover'
  profile.mission.tasks.push(
    { id: 'recover-hover', kind: 'vtol-mode', mode: 'hover', headingRad: 0, timeoutMs: 45000, next: 'recover-land' },
    { id: 'recover-land', kind: 'land', positionM: [0, 0, 0], acceptanceM: .3, maxArrivalSpeedMps: .2, settleMs: 200, timeoutMs: 35000 },
  )
  profile.createSession = () => {
    const session = factory(), render = session.renderMeasurement
    return { ...session, renderMeasurement(state, atMs, reference) {
      const packet = render(state, atMs, reference)
      if (atMs >= observedFromMs) packet.values.batteryEnergyUsedWh = reserveCrossedWh
      return packet
    } }
  }
  return profile
}

test('crossing the reserve stops every flight phase and never starts a declared recovery instead', () => {
  const nominal = runVehicleSimulation(electrical(), { seconds: 180 })
  expect(nominal.status).toBe('completed')
  for (const taskId of ['front', 'cruise-leg', 'back', 'land']) {
    const during = nominal.path.filter(row => row.mission.taskId === taskId)
    const middle = during[Math.floor(during.length / 2)]!.atMs, crossesAtMs = middle - middle % 20
    const run = runVehicleSimulation(electrical(crossesAtMs), { seconds: 180 })
    expect(run).toMatchObject({ status: 'blocked', fault: 'mission-battery-reserve', mission: { state: 'blocked', taskId, reason: 'mission-battery-reserve' } })
    expect(run.mission.recovery).toBeUndefined()
    // Capture to delivery is 60 ms, then one 20 ms control step.
    expect(run.path.at(-1)!.atMs - crossesAtMs).toBeLessThanOrEqual(100)
    expect(run.board.actuators).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
    expect(run.board.expiresAtMs).toBeNull()
    expect(replayVehicleMission(run.trace).snapshot()).toEqual(run.mission)
  }
}, 120_000)

test('a plan whose cruise altitude leaves the envelope is refused before takeoff', () => {
  const plan = (down: number) => {
    const { mission } = createVtolTransitionProfile(), leg = mission.tasks.find(task => task.id === 'cruise-leg')!
    if (leg.kind !== 'waypoint') throw new Error('fixture')
    leg.positionM = [180, 0, down]
    return mission
  }
  for (const step of [0, vtolCruiseStepM, -vtolCruiseStepM]) expect(() => validateVehicleMission(plan(-15 + step))).not.toThrow()
  for (const step of [1.1, -1.1, 3, -3]) expect(() => validateVehicleMission(plan(-15 + step))).toThrow('cruise altitude')
})
