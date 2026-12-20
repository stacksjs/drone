import { expect, test } from 'bun:test'
import { createSimulatedMultirotorController } from '../../resources/functions/drone/controls/controller'
import { lqrAxisGain, lqrDesignModel } from '../../resources/functions/drone/controls/lqr'
import { axisMpcProblem, createAxisMpc } from '../../resources/functions/drone/controls/mpc'
import { controlScenarios, simulateMultirotor } from '../../resources/functions/drone/controls/simulation'

const lqrMove = (axis: 'roll' | 'yaw', x: number[]) => -lqrAxisGain(axis).reduce((sum, k, i) => sum + k * x[i]!, 0)

test('with the limit inactive the first MPC move is the LQR law', () => {
  for (const axis of ['roll', 'yaw'] as const) {
    for (const x of [[0, 0, 0.05, 0], [0.01, 0.1, -0.05, 0.02], [0, 0, 0.15, 0.02]]) {
      expect(createAxisMpc(axis).solve(x)).toBeCloseTo(lqrMove(axis, x), 4)
      expect(createAxisMpc(axis, { iterations: 400 }).solve(x)).toBeCloseTo(lqrMove(axis, x), 8)
    }
  }
  const problem = axisMpcProblem('roll')
  expect(problem.horizon).toBe(10)
  expect(problem.limit).toBe(0.6)
  expect(createAxisMpc('roll').solve([0, 0, Number.NaN, 0])).toBeNaN()
  expect(() => createAxisMpc('roll', { horizon: 0 })).toThrow()
  expect(() => createAxisMpc('roll', { inputLimit: 0 })).toThrow()
  expect(() => createAxisMpc('roll', { iterations: 0 })).toThrow()
})

test('when the limit binds the plan respects it and lowers the realized cost against clipped LQR', () => {
  const { a, b } = lqrDesignModel('roll'), limit = 0.05
  const fly = (law: (x: number[]) => number) => {
    let x = [0, 0, 1, 0], cost = 0
    for (let step = 0; step < 300; step++) {
      const u = law(x)
      expect(Math.abs(u)).toBeLessThanOrEqual(limit + 1e-12)
      cost += 0.02 * x[1]! ** 2 + x[2]! ** 2 + 2 * x[3]! ** 2 + 4 * u * u
      x = [0, 1, 2, 3].map(i => a.slice(i * 4, i * 4 + 4).reduce((sum, v, j) => sum + v * x[j]!, 0) + b[i]! * u)
    }
    return cost
  }
  const mpc = createAxisMpc('roll', { inputLimit: limit })
  const clipped = fly(x => Math.max(-limit, Math.min(limit, lqrMove('roll', x)))), planned = fly(x => mpc.solve(x))
  expect(planned).toBeLessThan(0.8 * clipped)
})

test('the MPC law flies every scenario like the LQR law, where the torque limit never binds', () => {
  for (const scenario of controlScenarios) {
    const lqr = simulateMultirotor({ scenario, seconds: 20, attitudeControl: 'lqr-v1' }), mpc = simulateMultirotor({ scenario, seconds: 20, attitudeControl: 'mpc-v1' })
    expect({ scenario, inhibit: mpc.metrics.firstInhibitMs }).toEqual({ scenario, inhibit: lqr.metrics.firstInhibitMs })
    expect(mpc.metrics.finalPositionErrorM).toBeCloseTo(lqr.metrics.finalPositionErrorM, 3)
    expect(mpc.response?.positionSettledAtMs).toBe(lqr.response?.positionSettledAtMs)
  }
  expect(() => createSimulatedMultirotorController({ headingAlignment: 'initial-simulation-north', attitudeControl: 'mpc-v1', disturbanceObserver: 'rate-dob-v1' })).toThrow()
}, 180000)
