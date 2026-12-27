import { describe, expect, test } from 'bun:test'
import { replayVehicleMission } from '../../resources/functions/drone/missions/vehicle'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'
import { vtolEnvelope } from '../../resources/functions/drone/vehicles/vtol/flight-controller'
import { createVtolTransitionProfile } from '../../resources/functions/drone/vehicles/vtol/transition-profile'

const neutral = [0, 0, 0, 0, 0, 0, 0, 0]
/** Change what the modeled aircraft does with its commands. The controller only sees the effect through its sensors. */
function broken(change: (actuators: number[], atMs: number) => void) {
  const profile = createVtolTransitionProfile(), create = profile.createSession
  profile.createSession = () => {
    const session = create(), plant = session.createPlant()
    let atMs = 0
    return { ...session, createPlant: () => ({ snapshot: () => plant.snapshot(), step(actuators, dtS, environment) {
      const applied = [...actuators]
      atMs += dtS * 1000
      change(applied, atMs)
      return plant.step(applied, dtS, environment)
    } }) }
  }
  return profile
}

describe('losses before the front transition', () => {
  for (const [task, atMs] of [['initial-hover', 800], ['depart', 6000]] as const) for (const failure of ['dropImu', 'dropPosition', 'dropVehicleSensor', 'rcOverride', 'kill', 'hostLost'] as const) {
    test(`VTOL ${task} withdraws its outputs for ${failure} and does not restart`, () => {
      const profile = createVtolTransitionProfile()
      profile.faults = (_scenario, nowMs) => nowMs >= atMs ? { [failure]: true } : {}
      const report = runVehicleSimulation(profile, { seconds: 60 })
      expect(report.path.filter(p => p.atMs < atMs).at(-1)!.mission.taskId).toBe(task)
      expect(report.status).toBe(failure === 'hostLost' ? 'host-lost' : 'blocked')
      expect(report.mission.state).not.toBe('completed')
      expect(report.path.some(p => p.mission.taskId === 'front')).toBe(false)
      expect(report.board.actuators).toEqual(neutral)
      expect(report.board.expiresAtMs).toBeNull()
      if (failure === 'hostLost') expect(report.board.fault).toBe('output-lease-expired')
      else expect(replayVehicleMission(report.trace).snapshot()).toEqual(report.mission)
      if (failure === 'rcOverride') expect(report.authority.events.some(event => event.to === 'manual')).toBe(true)
      if (failure === 'kill') expect(report.authority.events.some(event => event.to === 'killed')).toBe(true)
    })
  }
})

describe('limits crossed in flight', () => {
  const cases = [
    // The lift rotors give 70 percent of what is asked, so height falls as the wing unloads.
    { name: 'weak lift rotors sag in the back transition', task: 'back', reason: 'vtol-envelope-altitude', change: (a: number[], atMs: number) => { if (atMs > 13500) for (let i = 0; i < 4; i++) a[i]! *= .7 } },
    { name: 'a lost lift rotor pitches the front transition', task: 'front', reason: 'vtol-envelope-pitch', change: (a: number[], atMs: number) => { if (atMs > 13500) a[0] = 0 } },
    { name: 'a stuck aileron rolls the cruise leg', task: 'cruise-leg', reason: 'vtol-envelope-roll', change: (a: number[], atMs: number) => { if (atMs > 20000) a[5] = .3 } },
  ]
  for (const { name, task, reason, change } of cases) test(name, () => {
    const report = runVehicleSimulation(broken(change), { seconds: 120 }), final = report.path.at(-1)!
    expect(report).toMatchObject({ status: 'blocked', fault: reason, mission: { state: 'blocked', taskId: task }, board: { actuators: neutral, expiresAtMs: null } })
    if (reason === 'vtol-envelope-altitude') {
      expect(final.truthPositionM[2]).toBeGreaterThan(-15 + vtolEnvelope.altitudeErrorM)
      expect(final.truthPositionM[2]).toBeLessThan(-12)
    }
    // Still in the air with no outputs: a stop, not a landing. The task ran once.
    expect(final.truthPositionM[2]).toBeLessThan(-10)
    expect(report.transitions.filter(row => row.taskId === task && row.state === 'running')).toHaveLength(1)
    expect(report.mission.recovery).toBeUndefined()
    expect(replayVehicleMission(report.trace).snapshot()).toEqual(report.mission)
  })
})

test('a pause during the landing stops the descent, and resume finishes it', () => {
  const report = runVehicleSimulation(createVtolTransitionProfile(), { seconds: 179, missionActions: [{ atMs: 67000, action: 'pause' }, { atMs: 77000, action: 'resume' }] })
  const held = report.path.filter(row => row.mission.state === 'paused')
  expect(held.length).toBeGreaterThan(400)
  expect(held.every(row => row.mission.taskId === 'land' && row.measurement!.values.onSurface === false)).toBe(true)
  const start = held[0]!.truthPositionM[2], settled = held.filter(row => row.atMs >= 72000).map(row => row.truthPositionM[2])
  expect(settled.length).toBeGreaterThan(0)
  // Pausing part way down, not above the site before the descent began.
  expect(start).toBeGreaterThan(-14)
  expect(Math.max(...settled) - Math.min(...settled)).toBeLessThan(.3)
  expect(Math.max(...settled)).toBeLessThan(start + 1.5)
  expect(report).toMatchObject({ status: 'completed', mission: { reason: 'landed' } })
  expect(Math.abs(report.finalTruthPositionM[2])).toBeLessThan(.05)
})
