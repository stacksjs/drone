import { expect, test } from 'bun:test'
import { createAirProfile } from '../../resources/functions/drone/vehicles/air'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'

test('a minute-long paused loiter holds altitude instead of spiralling into the ground', () => {
  // Before the coordinated-turn pitch feedforward this run reached the ground at 32.9 s and the
  // mission blocked on estimator loss while still paused.
  const report = runVehicleSimulation(createAirProfile('nominal'), { scenario: 'nominal', seconds: 75, missionActions: [{ atMs: 10000, action: 'pause' }, { atMs: 70000, action: 'resume' }] })
  const paused = report.path.filter(row => row.atMs >= 10000 && row.atMs < 70000)
  expect(paused.every(row => row.mission.state === 'paused')).toBe(true)
  const pauseHeight = -paused[0]!.truthPositionM[2]
  const heights = paused.filter(row => row.atMs >= 18000).map(row => -row.truthPositionM[2])
  expect(Math.min(...heights)).toBeGreaterThan(pauseHeight - 4)
  expect(Math.max(...heights)).toBeLessThan(pauseHeight + 4)
  // It stays near its loiter centre, 45 m left of the pause point. The orbit is a drifting loop of
  // up to about 150 m rather than a 45 m circle, because the roll loop is slow.
  const start = paused[0]!.truthPositionM, centre = [start[0], start[1] + 45]
  expect(Math.max(...paused.map(row => Math.hypot(row.truthPositionM[0] - centre[0]!, row.truthPositionM[1] - centre[1]!)))).toBeLessThan(160)
}, 240000)
