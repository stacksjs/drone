import { expect, test } from 'bun:test'
import { createAirProfile } from '../../resources/functions/drone/vehicles/air'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'

test('a minute-long paused loiter holds altitude instead of spiralling into the ground', () => {
  // Before the coordinated-turn pitch feedforward this run reached the ground at 32.9 s and the
  // mission blocked on estimator loss while still paused.
  const report = runVehicleSimulation(createAirProfile('nominal'), { scenario: 'nominal', seconds: 75, missionActions: [{ atMs: 10000, action: 'pause' }, { atMs: 70000, action: 'resume' }] })
  const paused = report.path.filter(row => row.atMs >= 10000 && row.atMs < 70000)
  expect(paused.length).toBeGreaterThan(0)
  expect(paused.every(row => row.mission.state === 'paused')).toBe(true)
  const pauseHeight = -paused[0]!.truthPositionM[2]
  const heights = paused.filter(row => row.atMs >= 18000).map(row => -row.truthPositionM[2])
  expect(heights.length).toBeGreaterThan(0)
  expect(Math.min(...heights)).toBeGreaterThan(pauseHeight - 4)
  expect(Math.max(...heights)).toBeLessThan(pauseHeight + 4)
  // Once settled it flies a coordinated 45 m circle around its centre, 45 m left of the pause point.
  // Before roll-damping compensation and turn coordination this was a loop drifting up to 150 m out.
  const start = paused[0]!.truthPositionM, centre = [start[0], start[1] + 45]
  const radii = paused.filter(row => row.atMs >= 20000).map(row => Math.hypot(row.truthPositionM[0] - centre[0]!, row.truthPositionM[1] - centre[1]!))
  expect(radii.length).toBeGreaterThan(0)
  expect(Math.min(...radii)).toBeGreaterThan(42)
  expect(Math.max(...radii)).toBeLessThan(48)
}, 240000)

test('a paused survey or landing resumes and lands on the runway with either energy control', () => {
  // Before turn coordination and approach re-entry each of these timed out: the aircraft circled the
  // waypoint at its turn radius, or descended along a final it was nowhere near.
  const cases = [
    { energyControl: 'bounded-energy-v1', pause: [10000, 30000] },
    { energyControl: 'tecs-v1', pause: [20000, 40000] },
    // During the landing task: it flies out about 330 m from the touchdown goal and rejoins final.
    { energyControl: 'bounded-energy-v1', pause: [25120, 40120] },
    { energyControl: 'tecs-v1', pause: [33120, 48120] },
  ] as const
  for (const { energyControl, pause } of cases) {
    const report = runVehicleSimulation(createAirProfile('nominal', { energyControl }), { scenario: 'nominal', seconds: 120, missionActions: [{ atMs: pause[0], action: 'pause' }, { atMs: pause[1], action: 'resume' }] })
    expect(report.status).toBe('completed')
    expect(Math.abs(report.finalTruthPositionM[0] - 650)).toBeLessThan(15)
    expect(Math.abs(report.finalTruthPositionM[1])).toBeLessThan(3)
    expect(report.finalTruthPositionM[2]).toBe(0)
  }
}, 600000)
