import { expect, test } from 'bun:test'
import { createSimulatedMultirotorController } from '../../resources/functions/drone/controls/controller'
import { discreteLqrGain, lqrAxisGain, lqrDelayStability, lqrDesignModel, lqrStableDelayPeriods, lqrWeights } from '../../resources/functions/drone/controls/lqr'
import { controlScenarios, simulateMultirotor } from '../../resources/functions/drone/controls/simulation'

test('the Riccati recursion matches known solutions and the design is stable', () => {
  // x+ = x + u with unit weights: P = golden ratio, K = P / (1 + P).
  expect(discreteLqrGain([1], [1], [1], 1).gain[0]).toBeCloseTo((Math.sqrt(5) - 1) / 2, 12)
  // A stable scalar with no state weight needs no control.
  expect(discreteLqrGain([0.5], [1], [0], 1).gain[0]).toBeCloseTo(0, 12)
  expect(() => discreteLqrGain([1], [1], [1], 0)).toThrow()
  expect(() => discreteLqrGain([1, 0], [1], [1], 1)).toThrow()
  // The design model closes stably: A - BK has every eigenvalue inside the unit circle by its powers.
  for (const axis of ['roll', 'pitch', 'yaw'] as const) {
    const { a, b } = lqrDesignModel(axis), k = lqrAxisGain(axis)
    expect(k.every(n => n > 0)).toBe(true)
    let x = [0.1, 0.5, 0.2, 0]
    for (let step = 0; step < 1000; step++) {
      const u = -k.reduce((sum, g, i) => sum + g * x[i]!, 0)
      x = [0, 1, 2, 3].map(i => a.slice(i * 4, i * 4 + 4).reduce((sum, v, j) => sum + v * x[j]!, 0) + b[i]! * u)
    }
    expect(Math.hypot(...x)).toBeLessThan(1e-6)
  }
  expect(lqrWeights.r).toBeGreaterThan(0)
})

test('with measurement delay the LQR loop stays stable across the accepted ages and has margin beyond them', () => {
  for (const axis of ['roll', 'pitch', 'yaw'] as const) {
    for (const delay of [0, 20, 40, 56]) expect(lqrDelayStability(axis, delay).stable).toBe(true)
    // The controller refuses samples older than 60 ms, three periods; the loop tolerates more than twice that.
    expect(lqrStableDelayPeriods(axis)).toBeGreaterThanOrEqual(7)
  }
  expect(() => lqrDelayStability('roll', 100)).toThrow()
})

test('the LQR law flies every scenario behind the same failure contract', () => {
  for (const scenario of controlScenarios) {
    const recorded = simulateMultirotor({ scenario, seconds: 20 }), lqr = simulateMultirotor({ scenario, seconds: 20, attitudeControl: 'lqr-v1' })
    expect({ scenario, inhibit: lqr.metrics.firstInhibitMs }).toEqual({ scenario, inhibit: recorded.metrics.firstInhibitMs })
    if (recorded.metrics.firstInhibitMs === null) {
      expect(lqr.metrics.finalPositionErrorM).toBeLessThan(0.1)
      // Where the vehicle moves, the LQR law turns no faster than the recorded cascade.
      if (scenario !== 'hover') expect(lqr.metrics.maxRateRadS).toBeLessThanOrEqual(recorded.metrics.maxRateRadS)
    }
  }
  expect(() => createSimulatedMultirotorController({ headingAlignment: 'initial-simulation-north', attitudeControl: 'lqr-v1', disturbanceObserver: 'rate-dob-v1' })).toThrow()
}, 180000)

test('the LQR law settles a mismatched airframe with added delay where the recorded cascade swings', () => {
  const lateRoll = (attitudeControl?: 'lqr-v1') => {
    const r = simulateMultirotor({ scenario: 'step', seconds: 20, sensorDelayMs: 40, plantMismatch: { inertiaScale: 1.3 }, ...(attitudeControl ? { attitudeControl } : {}) })
    return { roll: Math.max(...r.trace.filter(t => t.atMs >= 14000).map(t => Math.abs(t.eulerRad[0]))), settled: r.response?.positionSettledAtMs ?? null }
  }
  const recorded = lateRoll(), lqr = lateRoll('lqr-v1')
  expect(recorded.roll).toBeGreaterThan(0.3)
  expect(recorded.settled).toBeNull()
  expect(lqr.roll).toBeLessThan(0.1)
  expect(lqr.settled).not.toBeNull()
}, 120000)
