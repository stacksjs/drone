import { expect, test } from 'bun:test'
import { rateDisturbanceObserver } from '../../resources/functions/drone/controls/controller'
import { simulateMultirotor } from '../../resources/functions/drone/controls/simulation'

type Report = ReturnType<typeof simulateMultirotor>
const peakTilt = (r: Report, fromMs: number) => Math.max(...r.trace.filter(t => t.atMs >= fromMs).map(t => Math.max(Math.abs(t.eulerRad[0]), Math.abs(t.eulerRad[1]))))
const peakError = (r: Report, fromMs: number) => Math.max(...r.trace.filter(t => t.atMs >= fromMs).map(t => Math.hypot(t.positionM[0] - t.targetM[0], t.positionM[1] - t.targetM[1])))
const lateRollSwing = (r: Report) => Math.max(...r.trace.filter(t => t.atMs >= 15000).map(t => Math.abs(t.eulerRad[0])))

test('the observer recovers a sustained body torque and rejects it faster than the rate PID', () => {
  const step = { fromMs: 5000, torqueNm: [0.08, -0.06, 0.02] as [number, number, number] }
  const pid = simulateMultirotor({ scenario: 'hover', seconds: 20, torqueStep: step })
  const observed = simulateMultirotor({ scenario: 'hover', seconds: 20, torqueStep: step, disturbanceObserver: 'rate-dob-v1' })
  expect(pid).not.toHaveProperty('disturbanceObserver')
  expect(observed.disturbanceObserver).toBe('rate-dob-v1')
  expect(observed.torqueStep).toEqual(step)
  const estimate = (observed.control as { disturbanceTorqueNm?: number[] }).disturbanceTorqueNm!
  for (let i = 0; i < 3; i++) expect(Math.abs(estimate[i]! - step.torqueNm[i]!)).toBeLessThan(0.001)
  expect(peakTilt(observed, 5000)).toBeLessThan(0.6 * peakTilt(pid, 5000))
  expect(peakError(observed, 5000)).toBeLessThan(0.3 * peakError(pid, 5000))
  expect(observed.metrics.firstInhibitMs).toBeNull()
  expect(rateDisturbanceObserver).toEqual({ cutoffHz: 2, limitNm: 0.15 })
}, 120000)

test('the observer costs inertia margin under sensor delay, which is recorded rather than hidden', () => {
  const at = (sensorDelayMs: number, inertiaScale: number, observer: boolean) => lateRollSwing(simulateMultirotor({ scenario: 'step', seconds: 20, sensorDelayMs, plantMismatch: { inertiaScale }, ...(observer ? { disturbanceObserver: 'rate-dob-v1' as const } : {}) }))
  // Without delay both settle at 1.1x inertia.
  expect(at(0, 1.1, false)).toBeLessThan(0.01)
  expect(at(0, 1.1, true)).toBeLessThan(0.01)
  // At 40 ms the observer is still oscillating at 1.1x where the PID nearly settles.
  expect(at(40, 1.1, true)).toBeGreaterThan(2 * at(40, 1.1, false))
}, 240000)

test('undeclared observer and torque step settings are refused', () => {
  expect(() => simulateMultirotor({ scenario: 'hover', seconds: 2, disturbanceObserver: 'luenberger' as never })).toThrow('Invalid simulated disturbance observer')
  expect(() => simulateMultirotor({ scenario: 'hover', seconds: 4, torqueStep: { fromMs: 100, torqueNm: [0.05, 0, 0] } })).toThrow('Invalid simulated torque step')
  expect(() => simulateMultirotor({ scenario: 'hover', seconds: 4, torqueStep: { fromMs: 1000, torqueNm: [0.2, 0, 0] } })).toThrow('Invalid simulated torque step')
})
