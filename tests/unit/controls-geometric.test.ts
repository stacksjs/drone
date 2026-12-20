import { expect, test } from 'bun:test'
import type { SimulatedControlInput } from '../../resources/functions/drone/controls/controller'
import { createSimulatedMultirotorController } from '../../resources/functions/drone/controls/controller'
import { so3AttitudeError } from '../../resources/functions/drone/controls/lift-controller'
import { multirotorModel } from '../../resources/functions/drone/controls/model'
import { controlScenarios, simulateMultirotor } from '../../resources/functions/drone/controls/simulation'
import { createEstimatorReplay } from '../../resources/functions/drone/estimation/replay'
import motion from '../fixtures/estimation/motion-v1.json'

const prototypeEstimate = createEstimatorReplay(motion).advanceTo(1040).estimate
function levelInput(angularRateRadS: [number, number, number]): SimulatedControlInput {
  const estimate = structuredClone(prototypeEstimate)
  estimate.nowMs = 1000
  estimate.attitude!.quaternionWxyz = [1, 0, 0, 0]; estimate.attitude!.capturedAtMs = 1000
  estimate.localPosition!.positionM = [0, 0, -1]; estimate.localPosition!.velocityMps = [0, 0, 0]
  estimate.localPosition!.capturedAtMs = 1000; estimate.localPosition!.predictedToMs = 1000
  return { kind: 'simulation', enabled: true, nowMs: 1000, estimate, angularRateRadS, rateCapturedAtMs: 1000, target: { positionM: [0, 0, -1], yawRad: 0, issuedAtMs: 1000 } }
}
const roll = (deg: number) => { const a = deg * Math.PI / 180; return [Math.cos(a / 2), Math.sin(a / 2), 0, 0] }

test('the SO(3) error is the angle at small tilt, peaks at 90 degrees and fades toward 180', () => {
  expect(so3AttitudeError([1, 0, 0, 0], [1, 0, 0, 0])).toEqual([0, 0, 0])
  const small = so3AttitudeError(roll(5), [1, 0, 0, 0])
  expect(small[0]).toBeCloseTo(Math.sin(5 * Math.PI / 180), 12)
  expect(Math.abs(small[1]) + Math.abs(small[2])).toBeLessThan(1e-12)
  expect(so3AttitudeError(roll(90), [1, 0, 0, 0])[0]).toBeCloseTo(1, 12)
  expect(so3AttitudeError(roll(170), [1, 0, 0, 0])[0]).toBeCloseTo(Math.sin(170 * Math.PI / 180), 12)
  // Rolled right of the goal gives a positive error, which the law turns into a left roll rate.
  expect(so3AttitudeError(roll(10), roll(0))[0]).toBeGreaterThan(0)
  expect(so3AttitudeError(roll(0), roll(10))[0]).toBeLessThan(0)
})

test('the geometric law cancels the gyroscopic moment of the measured rate', () => {
  const rate: [number, number, number] = [1, 0, 1], j = multirotorModel.inertiaKgM2
  const quaternion = createSimulatedMultirotorController({ headingAlignment: 'initial-simulation-north' }).step(levelInput(rate))
  const geometric = createSimulatedMultirotorController({ headingAlignment: 'initial-simulation-north', attitudeControl: 'geometric-so3-v1' }).step(levelInput(rate))
  // Level and on target, both laws command zero rate, so the torques differ by omega x J omega alone.
  const gyroscopic = [rate[1] * j[2]! * rate[2] - rate[2] * j[1]! * rate[1], rate[2] * j[0]! * rate[0] - rate[0] * j[2]! * rate[2], rate[0] * j[1]! * rate[1] - rate[1] * j[0]! * rate[0]]
  for (let i = 0; i < 3; i++) expect(geometric.desiredWrench!.torqueNm[i]! - quaternion.desiredWrench!.torqueNm[i]!).toBeCloseTo(gyroscopic[i]!, 12)
  expect(() => createSimulatedMultirotorController({ headingAlignment: 'initial-simulation-north', attitudeControl: 'lqr' as never })).toThrow()
})

test('the geometric law flies every scenario behind the same failure contract', () => {
  for (const scenario of controlScenarios) {
    const recorded = simulateMultirotor({ scenario, seconds: 20 }), geometric = simulateMultirotor({ scenario, seconds: 20, attitudeControl: 'geometric-so3-v1' })
    expect({ scenario, inhibit: geometric.metrics.firstInhibitMs }).toEqual({ scenario, inhibit: recorded.metrics.firstInhibitMs })
    if (recorded.metrics.firstInhibitMs === null) {
      expect(Math.abs(geometric.metrics.finalPositionErrorM - recorded.metrics.finalPositionErrorM)).toBeLessThan(0.01)
      expect(geometric.response?.positionSettledAtMs).toBe(recorded.response?.positionSettledAtMs)
    }
  }
}, 180000)

test('in a near-reversal yaw turn the geometric law tilts less but turns later', () => {
  const run = (attitudeControl?: 'geometric-so3-v1') => {
    const r = simulateMultirotor({ scenario: 'step', seconds: 20, targetYawRad: 3, ...(attitudeControl ? { attitudeControl } : {}) })
    const arrived = r.trace.find(t => t.atMs > 2000 && Math.abs(Math.atan2(Math.sin(t.eulerRad[2] - 3), Math.cos(t.eulerRad[2] - 3))) < 0.05)!.atMs
    return { tilt: r.metrics.maxTiltRad, settled: r.response!.positionSettledAtMs!, arrived }
  }
  const recorded = run(), geometric = run('geometric-so3-v1')
  expect(recorded.tilt).toBeGreaterThan(0.7)
  expect(geometric.tilt).toBeLessThan(0.5)
  expect(geometric.settled).toBeLessThan(recorded.settled)
  expect(geometric.arrived - recorded.arrived).toBeGreaterThan(1500)
}, 120000)
