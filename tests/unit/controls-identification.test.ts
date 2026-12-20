import { expect, test } from 'bun:test'
import { rateDoublet, rateDoubletV1, recommendRateGainScale } from '../../resources/functions/drone/controls/identification'
import { simulateMultirotor } from '../../resources/functions/drone/controls/simulation'

const lateRollSwing = (r: ReturnType<typeof simulateMultirotor>) => Math.max(...r.trace.filter(t => t.atMs >= 15000).map(t => Math.abs(t.eulerRad[0])))

test('the doublet excites one axis at a time, positive then negative, then rests', () => {
  const at = (offsetMs: number) => rateDoublet(rateDoubletV1.startMs + offsetMs)
  expect(rateDoublet(rateDoubletV1.startMs - 20)).toEqual([0, 0, 0])
  expect(at(0)).toEqual([0.6, 0, 0])
  expect(at(rateDoubletV1.halfMs)).toEqual([-0.6, 0, 0])
  expect(at(2 * rateDoubletV1.halfMs)).toEqual([0, 0, 0])
  expect(at(2 * rateDoubletV1.halfMs + rateDoubletV1.restMs)).toEqual([0, 0.6, 0])
  expect(at(2 * (2 * rateDoubletV1.halfMs + rateDoubletV1.restMs))).toEqual([0, 0, 0.4])
  expect(at(3 * (2 * rateDoubletV1.halfMs + rateDoubletV1.restMs))).toEqual([0, 0, 0])
})

test('hover identification recovers mismatched inertia and its gain scale restores a settled step', () => {
  const plant = { sensorDelayMs: 40, plantMismatch: { inertiaScale: 1.3 } }
  const identified = simulateMultirotor({ scenario: 'hover', seconds: 20, ...plant, identification: 'rate-doublet-v1' }).identification!
  expect(identified.guardTrippedAtMs).toBeNull()
  for (const [axis, nominal] of [0.03, 0.03, 0.05].entries()) {
    expect(identified.fits![axis]!.inertiaKgM2 / nominal).toBeCloseTo(1.3, 1)
    expect(identified.fits![axis]!.rSquared).toBeGreaterThan(0.95)
  }
  expect('scale' in identified.recommendation).toBe(true)
  const scale = (identified.recommendation as { scale: number }).scale
  expect(Math.abs(scale - 1.3)).toBeLessThan(0.03)
  const fixed = simulateMultirotor({ scenario: 'step', seconds: 20, ...plant })
  const tuned = simulateMultirotor({ scenario: 'step', seconds: 20, ...plant, rateGainScale: scale })
  expect(lateRollSwing(fixed)).toBeGreaterThan(0.1)
  expect(lateRollSwing(tuned)).toBeLessThan(0.01)
}, 240000)

test('the excitation guard stops a doublet that tilts too far and no gain is recommended', () => {
  const run = simulateMultirotor({ scenario: 'hover', seconds: 20, sensorDelayMs: 20, plantMismatch: { inertiaScale: 2 }, sensorErrors: { seed: 3, gyroNoiseRadS: 0.005, accelNoiseMps2: 0.2 }, identification: 'rate-doublet-v1' })
  expect(run.identification!.guardTrippedAtMs).not.toBeNull()
  expect(run.identification!.recommendation).toEqual({ refused: 'excitation-guard-tripped' })
}, 120000)

test('poor or inconsistent fits are refused rather than clamped, and undeclared settings are rejected', () => {
  const fit = (inertiaKgM2: number, rSquared = 0.99) => ({ inertiaKgM2, dampingNms: 0, biasNm: 0, samples: 80, rSquared })
  const nominal = [0.03, 0.03, 0.05]
  expect((recommendRateGainScale([fit(0.039), fit(0.039), fit(0.065)], nominal) as { scale: number }).scale).toBeCloseTo(1.3, 9)
  expect(recommendRateGainScale([fit(0.039, 0.5), fit(0.039), fit(0.065)], nominal)).toEqual({ refused: 'axis-0-fit-quality' })
  expect(recommendRateGainScale([fit(0.03), fit(0.06), fit(0.05)], nominal)).toEqual({ refused: 'roll-pitch-disagreement' })
  expect(recommendRateGainScale([fit(0.1), fit(0.1), fit(0.05)], nominal)).toEqual({ refused: 'scale-outside-envelope' })
  expect(() => simulateMultirotor({ scenario: 'hover', seconds: 20, identification: 'chirp' as never })).toThrow('Invalid simulated identification')
  expect(() => simulateMultirotor({ scenario: 'hover', seconds: 8, identification: 'rate-doublet-v1' })).toThrow('full doublet schedule')
})
