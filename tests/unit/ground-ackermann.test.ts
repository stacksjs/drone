import { expect, test } from 'bun:test'
import { ackermannMinimumTurningRadiusM, ackermannModel, ackermannOdometryChassis, ackermannPath, ackermannWheelbaseM, createAckermannPlant, planAckermannCoverage } from '../../resources/functions/drone/vehicles/ground/ackermann'
import { createGroundOdometry, groundStoppingEnvelope } from '../../resources/functions/drone/vehicles/ground/odometry'
import { createGroundProfile, groundScenarios } from '../../resources/functions/drone/vehicles/ground/profile'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'
import { groundContext, groundPacket } from '../fixtures/ground/context'

const still = { windMps: [0, 0, 0] as [number, number, number], currentMps: [0, 0, 0] as [number, number, number] }

test('the Ackermann plant turns with the kinematic bicycle and a rate-limited steering servo', () => {
  const first = createAckermannPlant().step([0, 1, 0, 0], 0.004, still)
  // 1.5 rad/s servo rate over one 4 ms step.
  expect(Number(first.details.steeringRad)).toBeCloseTo(0.006, 12)
  expect(ackermannMinimumTurningRadiusM).toBeCloseTo(0.7 / Math.tan(0.55), 12)
  for (const [drive, steer] of [[0.4, 1], [-0.4, -1]] as const) {
    const plant = createAckermannPlant()
    let state = plant.snapshot()
    for (let i = 0; i < 1000; i++) state = plant.step([drive, steer, 0, 0], 0.004, still)
    const speed = Number(state.details.speedMps), steering = Number(state.details.steeringRad)
    // Forward with right lock and reverse with left lock both yaw clockwise (positive NED).
    expect(state.angularRateRadS[2]).toBeGreaterThan(0.5)
    expect(Math.abs(state.angularRateRadS[2] - speed * Math.tan(steering) / ackermannWheelbaseM)).toBeLessThan(0.1 * Math.abs(state.angularRateRadS[2]))
    // The rear axle carries no lateral speed in the kinematic limit, so the midpoint slides b * r.
    expect(Math.abs(Number(state.details.lateralMps) - ackermannModel.rearAxleM * state.angularRateRadS[2])).toBeLessThan(0.05)
  }
  expect(() => createAckermannPlant().step([0, 1.1, 0, 0], 0.004, still)).toThrow('Invalid Ackermann actuator command')
  expect(() => createAckermannPlant({ friction: 0 })).toThrow('Invalid modeled wheel friction')
})

test('omega headland turns join strips closer than two turning radii without exceeding the radius', () => {
  const radius = 1.4, plan = planAckermannCoverage({ lengthM: 3, lanes: 3, swathM: 0.8, turningRadiusM: radius })
  expect(plan.segments.map(s => s.kind)).toEqual(['strip', 'turn', 'strip', 'turn', 'strip'])
  const turn = plan.segments[1]!.pointsM
  // It first swings away from the next strip, then returns exactly onto it.
  expect(turn[0]![1]).toBeLessThan(0)
  expect(turn.at(-1)).toEqual([3, 0.8, 0])
  const centers = [[3, -radius], [3 + Math.sqrt(4 * radius ** 2 - (0.4 + radius) ** 2), 0.4], [3, 0.8 + radius]]
  for (const point of turn) expect(Math.min(...centers.map(c => Math.abs(Math.hypot(point[0] - c[0]!, point[1] - c[1]!) - radius)))).toBeLessThan(1e-9)
  let previous: [number, number, number] = [3, 0, 0]
  for (const point of turn) { expect(Math.hypot(point[0] - previous[0], point[1] - previous[1])).toBeLessThanOrEqual(0.6 + 1e-9); previous = point }
  // The second turn runs south of the origin strip end and mirrors the first.
  expect(plan.segments[3]!.pointsM.at(-1)).toEqual([0, 1.6, 0])
  expect(Math.min(...plan.segments[3]!.pointsM.map(p => p[0]))).toBeCloseTo(-plan.headlandM, 1)
  expect(plan.footprintM.maxNorth).toBeCloseTo(3 + plan.headlandM, 12)
  expect(plan.limitations).toContain('headland-must-be-clear')
  expect(() => planAckermannCoverage({ lengthM: 3, lanes: 2, swathM: 0.8, turningRadiusM: 1 })).toThrow('Ackermann coverage')
  expect(() => planAckermannCoverage({ lengthM: 3, lanes: 2, swathM: 1, turningRadiusM: 3.1 })).toThrow('Ackermann coverage')
})

test('the pursued chain runs through drive-through waypoints and stops at the first stop point', () => {
  const plan = createGroundProfile('nominal', { chassis: 'ackermann' }).mission
  const chain = ackermannPath(plan, 'coverage-0', [3, 0, 0])
  expect(chain.stopAtEnd).toBe(true)
  expect(chain.pathM.at(-1)).toEqual([0, 0.8, 0])
  expect(chain.pathM).toHaveLength(plan.tasks.filter(t => t.id.startsWith('coverage-')).length)
  expect(ackermannPath(plan, 'home', [0, 0, 0])).toEqual({ pathM: [[0, 0, 0]], stopAtEnd: true })
})

test('Ackermann odometry requires its own calibration and a bounded steering angle', () => {
  const odometry = createGroundOdometry(ackermannOdometryChassis), context = groundContext()
  expect(odometry.step(context.measurement, context.estimate, context.nowMs).reason).toBe('ground-sensor-invalid')
  const packet = groundPacket()
  packet.values.calibration = ackermannOdometryChassis.calibration
  packet.values.steeringRad = 0.2
  expect(createGroundOdometry(ackermannOdometryChassis).step(packet, context.estimate, context.nowMs)).toMatchObject({ healthy: true })
  packet.values.steeringRad = 0.6
  expect(createGroundOdometry(ackermannOdometryChassis).step(packet, context.estimate, context.nowMs).healthy).toBe(false)
  expect(groundStoppingEnvelope(0.5, 40, 0.03, ackermannModel.bodyRadiusM) - groundStoppingEnvelope(0.5, 40, 0.03)).toBeCloseTo(0.1, 12)
})

test('the Ackermann chassis mows with headland turns, delivers, and releases to neutral on every fault', () => {
  expect(() => createGroundProfile('nominal', { chassis: 'tracked' as never })).toThrow('Unknown ground chassis')
  const profile = createGroundProfile('nominal', { chassis: 'ackermann' })
  expect(profile.name).toBe('Owned Ackermann ground vehicle')
  expect(profile.actuators.map(a => a.name)).toEqual(['drive-torque', 'steering', 'mower-enable', 'spring-brake'])
  expect(createGroundProfile().name).toBe('Owned differential ground vehicle')
  const mowing = runVehicleSimulation(profile, { scenario: 'nominal', seconds: 120 })
  expect(mowing.status).toBe('completed')
  let secondStrip = 0, estimator = 0, reverse = 0, wasReversing = false
  for (const row of mowing.path) {
    const [n, e] = row.truthPositionM
    if (row.mission.taskId === 'coverage-19' && n > 0.5 && n < 2.5) secondStrip = Math.max(secondStrip, Math.abs(e - 0.8))
    if (row.positionM) estimator = Math.max(estimator, Math.hypot(row.positionM[0] - n, row.positionM[1] - e))
    const reversing = row.actuators[0]! < -0.05 && Math.abs(row.actuators[1]!) > 0.99
    if (reversing && !wasReversing) reverse++
    wasReversing = reversing
  }
  expect(secondStrip).toBeLessThan(0.12)
  expect(estimator).toBeLessThan(0.01)
  // The return to the rally starts beside it, inside a minimum turning circle, so it backs out.
  expect(reverse).toBeGreaterThan(0)
  expect(Math.hypot(...mowing.finalTruthPositionM)).toBeLessThan(0.15)
  expect(runVehicleSimulation(createGroundProfile('logistics', { chassis: 'ackermann' }), { scenario: 'logistics', seconds: 120 }).status).toBe('completed')
  for (const scenario of groundScenarios.filter(s => !['nominal', 'logistics'].includes(s))) {
    const result = runVehicleSimulation(createGroundProfile(scenario, { chassis: 'ackermann' }), { scenario, seconds: 20 })
    expect(result.status).toBe(scenario === 'host-loss' ? 'host-lost' : 'blocked')
    expect(result.board.actuators).toEqual([0, 0, 0, 1])
  }
}, 240000)
