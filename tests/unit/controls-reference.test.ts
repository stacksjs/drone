import type { SimulatedControlInput } from '../../resources/functions/drone/controls/controller'
import type { SensorVector } from '../../resources/functions/drone/sensors/types'
import { expect, test } from 'bun:test'
import { createSimulatedMultirotorController } from '../../resources/functions/drone/controls/controller'
import { axisMargins } from '../../resources/functions/drone/controls/margins'
import { multirotorReferenceLimits, simulateMultirotor } from '../../resources/functions/drone/controls/simulation'
import { createEstimatorReplay } from '../../resources/functions/drone/estimation/replay'
import motion from '../fixtures/estimation/motion-v1.json'

const start: SensorVector = [0, 0, -1], step: SensorVector = [2, 1, -0.5], length = Math.hypot(...step)
const along = (p: SensorVector) => p.reduce((sum, n, i) => sum + (n - start[i]!) * step[i]! / length, 0)

test('the acceleration preview is the reciprocal of the linear roll crossover', () => {
  const crossover = axisMargins('roll', { sensorDelayMs: 0 }).gainCrossoverRadS!
  expect(multirotorReferenceLimits.accelerationPreviewS).toBeCloseTo(1 / crossover, 2)
})

test('a jerk-limited reference with feedforward moves smoothly where the recorded step lurches', () => {
  for (const scenario of ['step', 'delay'] as const) {
    const recorded = simulateMultirotor({ scenario, seconds: 20 }), smooth = simulateMultirotor({ scenario, seconds: 20, targetProfile: 'jerk-limited-v1' })
    expect('targetProfile' in recorded).toBe(false)
    expect(smooth.targetProfile).toBe('jerk-limited-v1')
    expect(smooth.referenceDurationS).toBeCloseTo(3.028, 3)
    // Peak tilt and body rate fall by more than a third.
    expect(smooth.metrics.maxTiltRad).toBeLessThan(0.7 * recorded.metrics.maxTiltRad)
    expect(smooth.metrics.maxRateRadS).toBeLessThan(0.65 * recorded.metrics.maxRateRadS)
    // The vehicle follows the moving reference within 0.35 m; the step target is 2.3 m away at first.
    const after = smooth.trace.filter(row => row.atMs >= 2000)
    expect(Math.max(...after.map(row => Math.hypot(...row.positionM.map((n, i) => n - row.targetM[i]!))))).toBeLessThan(0.35)
    expect(smooth.metrics.finalPositionErrorM).toBeLessThan(0.02)
    expect(smooth.metrics.firstInhibitMs).toBeNull()
    // The cost: a lightly damped outer loop overshoots the end by more than the speed-limited step.
    const overshoot = (rows: typeof after) => Math.max(...rows.map(row => along(row.positionM))) - length
    expect(overshoot(after)).toBeLessThan(0.1)
    expect(overshoot(after)).toBeGreaterThan(overshoot(recorded.trace.filter(row => row.atMs >= 2000)))
    expect(smooth.response.positionSettledAtMs!).toBeGreaterThan(recorded.response.positionSettledAtMs!)
  }
}, 180_000)

test('declaring the recorded step or a hover changes nothing but the report', () => {
  for (const [scenario, targetProfile] of [['step', 'step'], ['hover', 'jerk-limited-v1']] as const) {
    const recorded = simulateMultirotor({ scenario, seconds: 6 }), declared = simulateMultirotor({ scenario, seconds: 6, targetProfile })
    expect(declared.metrics).toEqual(recorded.metrics)
    expect(declared.trace).toEqual(recorded.trace)
    expect('referenceDurationS' in declared).toBe(false)
  }
  expect(() => simulateMultirotor({ scenario: 'step', seconds: 2, targetProfile: 'bang-bang' as never })).toThrow('target profile')
}, 60_000)

const prototype = createEstimatorReplay(motion).advanceTo(1040).estimate
function input(nowMs: number, target: Partial<SimulatedControlInput['target']>): SimulatedControlInput {
  const estimate = structuredClone(prototype)
  estimate.nowMs = nowMs
  estimate.attitude!.quaternionWxyz = [1, 0, 0, 0]
  estimate.attitude!.capturedAtMs = nowMs
  estimate.localPosition!.positionM = [0, 0, -1]
  estimate.localPosition!.velocityMps = [0, 0, 0]
  estimate.localPosition!.capturedAtMs = nowMs
  estimate.localPosition!.predictedToMs = nowMs
  return { kind: 'simulation', enabled: true, nowMs, estimate, angularRateRadS: [0, 0, 0], rateCapturedAtMs: nowMs, target: { positionM: [0, 0, -1], yawRad: 0, issuedAtMs: nowMs, ...target } }
}

test('feedforward enters the velocity and acceleration commands and implausible values inhibit', () => {
  const plain = createSimulatedMultirotorController({ headingAlignment: 'initial-simulation-north' }).step(input(1000, {}))
  const fed = createSimulatedMultirotorController({ headingAlignment: 'initial-simulation-north' }).step(input(1000, { velocityMps: [1, 0, 0], accelerationMps2: [0.5, 0, 0] }))
  expect(fed.desiredVelocityMps![0] - plain.desiredVelocityMps![0]).toBeCloseTo(1, 12)
  // Velocity error 1 m/s through kp 1.6 plus its first integral step, then the 0.5 m/s^2 feedforward.
  expect(fed.desiredAccelerationMps2![0]).toBeCloseTo(1.6 + 0.25 * 0.02 + 0.5, 12)
  for (const bad of [{ velocityMps: [6, 0, 0] as SensorVector }, { accelerationMps2: [0, Number.NaN, 0] as SensorVector }]) {
    const result = createSimulatedMultirotorController({ headingAlignment: 'initial-simulation-north' }).step(input(1000, bad))
    expect([result.inhibited, result.reason]).toEqual([true, 'invalid-or-stale-target'])
  }
})
