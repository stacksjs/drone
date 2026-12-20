import type { SimulatedControlInput } from '../../resources/functions/drone/controls/controller'
import type { Motors, Wrench } from '../../resources/functions/drone/controls/model'
import { expect, test } from 'bun:test'
import { allocateQuadX, allocateQuadXPriority, quadXWrench } from '../../resources/functions/drone/controls/allocation'
import { createSimulatedMultirotorController } from '../../resources/functions/drone/controls/controller'
import { createSimulatedLiftController } from '../../resources/functions/drone/controls/lift-controller'
import { multirotorModel } from '../../resources/functions/drone/controls/model'
import { simulateMultirotor } from '../../resources/functions/drone/controls/simulation'
import { createEstimatorReplay } from '../../resources/functions/drone/estimation/replay'
import motion from '../fixtures/estimation/motion-v1.json'

const hover = multirotorModel.massKg * multirotorModel.gravityMps2
const level: Motors = [hover / 4, hover / 4, hover / 4, hover / 4]

test('a feasible request is allocated exactly as the recorded clipping profile does', () => {
  const wrench: Wrench = { thrustN: hover + 1, torqueNm: [0.05, -0.03, 0.02] }
  const priority = allocateQuadXPriority(wrench, level, 0.02), clipped = allocateQuadX(wrench, level, 0.02)
  priority.motorsN.forEach((n, i) => expect(n).toBeCloseTo(clipped.motorsN[i]!, 12))
  expect([priority.limited, priority.clipped, priority.rollPitchScale, priority.yawScale, priority.collectiveShiftN]).toEqual([false, false, 1, 1, 0])
  expect(allocateQuadXPriority(wrench, level, 0.02, false).motorsN).toEqual([0, 0, 0, 0])
  expect(() => allocateQuadXPriority({ thrustN: Number.NaN, torqueNm: [0, 0, 0] }, level, 0.02)).toThrow()
})

test('a yaw demand that clipping turns into pitch is reduced instead', () => {
  const wrench: Wrench = { thrustN: hover, torqueNm: [0.6, 0, 0.25] }
  const clipped = allocateQuadX(wrench, level, 0.1), priority = allocateQuadXPriority(wrench, level, 0.1)
  // Clipping two motors leaves an unrequested pitch torque and less roll than asked.
  expect(Math.abs(clipped.achieved.torqueNm[1])).toBeGreaterThan(0.03)
  expect(clipped.achieved.torqueNm[0]).toBeLessThan(0.58)
  expect(priority.achieved.torqueNm[0]).toBeCloseTo(0.6, 12)
  expect(priority.achieved.torqueNm[1]).toBeCloseTo(0, 12)
  expect(priority.achieved.thrustN).toBeCloseTo(hover, 12)
  expect(priority.yawScale).toBeGreaterThan(0.5)
  expect(priority.yawScale).toBeLessThan(1)
  expect(priority.achieved.torqueNm[2]).toBeCloseTo(0.25 * priority.yawScale, 12)
  expect(priority.limited).toBe(true)
})

test('unattainable roll and pitch keep their direction; the collective moves before them', () => {
  const tooMuch = allocateQuadXPriority({ thrustN: hover, torqueNm: [3, 3, 0.1] }, level, 0.1)
  expect(tooMuch.rollPitchScale).toBeLessThan(1)
  expect(tooMuch.achieved.torqueNm[0] / tooMuch.achieved.torqueNm[1]).toBeCloseTo(1, 12)
  expect(tooMuch.achieved.torqueNm[0]).toBeCloseTo(3 * tooMuch.rollPitchScale, 12)
  expect(tooMuch.yawScale).toBe(0)
  // Near full thrust a roll demand lowers the collective rather than losing roll.
  const top: Motors = [9.5, 9.5, 9.5, 9.5]
  const climb = allocateQuadXPriority({ thrustN: 38, torqueNm: [0.4, 0, 0] }, top, 0.02)
  expect(climb.achieved.torqueNm[0]).toBeCloseTo(0.4, 12)
  expect(climb.collectiveShiftN).toBeLessThan(0)
  expect(climb.achieved.thrustN).toBeCloseTo(38 + 4 * climb.collectiveShiftN, 12)
})

test('every allocation respects thrust and slew windows and reports what it delivered', () => {
  let seed = 7
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  let clippedCases = 0
  for (let k = 0; k < 3000; k++) {
    const previous = [0, 1, 2, 3].map(() => random() * 10) as Motors
    const dt = [0.004, 0.02, 0.05][k % 3]!
    const wrench: Wrench = { thrustN: random() * 45, torqueNm: [(random() - 0.5) * 4, (random() - 0.5) * 4, (random() - 0.5) * 0.8] }
    const result = allocateQuadXPriority(wrench, previous, dt)
    result.motorsN.forEach((n, i) => {
      expect(n).toBeGreaterThanOrEqual(0)
      expect(n).toBeLessThanOrEqual(multirotorModel.maxMotorThrustN)
      expect(Math.abs(n - previous[i]!)).toBeLessThanOrEqual(multirotorModel.motorSlewNPerS * dt + 1e-9)
    })
    const achieved = quadXWrench(result.motorsN)
    expect(result.achieved.thrustN).toBeCloseTo(achieved.thrustN, 12)
    if (result.clipped) { clippedCases++; continue }
    for (const axis of [0, 1]) expect(result.achieved.torqueNm[axis]).toBeCloseTo(wrench.torqueNm[axis]! * result.rollPitchScale, 9)
    expect(result.achieved.torqueNm[2]).toBeCloseTo(wrench.torqueNm[2] * result.yawScale, 9)
    expect(result.yawScale).toBeGreaterThanOrEqual(0)
    expect(result.yawScale).toBeLessThanOrEqual(1)
  }
  // Random previous motors are often too far apart for one common collective inside one slew step.
  expect(clippedCases).toBeGreaterThan(0)
  expect(clippedCases).toBeLessThan(3000)
})

test('motors too far apart for one slew step fall back to clipping and say so', () => {
  const result = allocateQuadXPriority({ thrustN: 20, torqueNm: [0, 0, 0] }, [10, 0, 10, 0], 0.02)
  expect(result.clipped).toBe(true)
  expect(result.motorsN).toEqual(allocateQuadX({ thrustN: 20, torqueNm: [0, 0, 0] }, [10, 0, 10, 0], 0.02).motorsN)
  expect(Number.isNaN(result.rollPitchScale)).toBe(true)
})

const prototype = createEstimatorReplay(motion).advanceTo(1040).estimate
function input(nowMs: number, climbing: boolean): SimulatedControlInput {
  const estimate = structuredClone(prototype)
  estimate.nowMs = nowMs
  estimate.attitude!.quaternionWxyz = [1, 0, 0, 0]
  estimate.attitude!.capturedAtMs = nowMs
  estimate.localPosition!.positionM = [0, 0, -1]
  estimate.localPosition!.velocityMps = [0, 0, 0]
  estimate.localPosition!.capturedAtMs = nowMs
  estimate.localPosition!.predictedToMs = nowMs
  return { kind: 'simulation', enabled: true, nowMs, estimate, angularRateRadS: [0, 0, 0], rateCapturedAtMs: nowMs, target: { positionM: [0, 0, climbing ? -1.5 : -1], yawRad: 0, issuedAtMs: nowMs } }
}

test('collective tracking bleeds velocity integral that pushes into a thrust shortfall', () => {
  // A vehicle that cannot climb: the allocator delivers at most 12 N against 14.7 N of weight.
  const capped = (wrench: Wrench) => {
    const thrustN = Math.min(12, wrench.thrustN)
    return { motorsN: [thrustN / 4, thrustN / 4, thrustN / 4, thrustN / 4] as Motors, achieved: { thrustN, torqueNm: [0, 0, 0] as Wrench['torqueNm'] }, limited: thrustN < wrench.thrustN }
  }
  const run = (thrustTracking: boolean) => {
    const controller = createSimulatedLiftController({ headingAlignment: 'initial-simulation-north' }, { massKg: multirotorModel.massKg, gravityMps2: multirotorModel.gravityMps2, rateScale: [1, 1, 1], attitudeControl: 'quaternion-error-v1', allocate: capped, thrustTracking })
    let output = controller.step(input(1000, true))
    for (let k = 1; k <= 600; k++) output = controller.step(input(1000 + 20 * k, true))
    return output.integrals.velocity[2]!
  }
  // Without tracking the climb integral winds until the vertical output saturates while nothing happens.
  expect(run(false)).toBeLessThan(-1.4)
  expect(Math.abs(run(true))).toBeLessThan(0.01)
})

test('collective tracking never drives the integral past zero during spool-up', () => {
  const controller = createSimulatedMultirotorController({ headingAlignment: 'initial-simulation-north', allocation: 'priority-v1' })
  const recorded = createSimulatedMultirotorController({ headingAlignment: 'initial-simulation-north' })
  for (let k = 0; k < 30; k++) {
    const a = controller.step(input(1000 + 20 * k, false)), b = recorded.step(input(1000 + 20 * k, false))
    // At the hover target there is no velocity error, so neither integral moves while motors spool up.
    expect(a.integrals.velocity[2]).toBe(0)
    expect(b.integrals.velocity[2]).toBe(0)
  }
  expect(() => createSimulatedMultirotorController({ headingAlignment: 'initial-simulation-north', allocation: 'fastest' as never })).toThrow('allocation profile')
})

test('the declared profile leaves recorded scenarios materially unchanged and reports itself', () => {
  for (const scenario of ['hover', 'step', 'wind'] as const) {
    const recorded = simulateMultirotor({ scenario, seconds: 20 }), priority = simulateMultirotor({ scenario, seconds: 20, allocation: 'priority-v1' })
    expect('allocation' in recorded).toBe(false)
    expect(priority.allocation).toBe('priority-v1')
    expect(priority.metrics.limitedTicks).toBe(recorded.metrics.limitedTicks)
    expect(Math.abs(priority.metrics.finalPositionErrorM - recorded.metrics.finalPositionErrorM)).toBeLessThan(0.005)
    expect(Math.abs(priority.metrics.maxTiltRad - recorded.metrics.maxTiltRad)).toBeLessThan(0.001)
    expect(priority.metrics.firstInhibitMs).toBeNull()
  }
  const turned = simulateMultirotor({ scenario: 'hover', seconds: 12, targetYawRad: Math.PI / 2, allocation: 'priority-v1' })
  expect(turned.targetYawRad).toBeCloseTo(Math.PI / 2, 15)
  expect(Math.abs(turned.trace.at(-1)!.eulerRad[2] - Math.PI / 2)).toBeLessThan(0.01)
  expect(() => simulateMultirotor({ scenario: 'hover', seconds: 2, targetYawRad: 4 })).toThrow('target yaw')
}, 120_000)
