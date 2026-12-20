import { expect, test } from 'bun:test'
import { createDynamicNotch, createNotchFilter, designNotch, notchResponse } from '../../resources/functions/drone/controls/notch'

test('the notch rejects its center exactly and passes DC and Nyquist', () => {
  const c = designNotch({ sampleHz: 1000, centerHz: 120, q: 3 })
  expect(notchResponse(c, 120).gain).toBeLessThan(1e-12)
  expect(notchResponse(c, 0).gain).toBeCloseTo(1, 12)
  expect(notchResponse(c, 500).gain).toBeCloseTo(1, 12)
  // Half-power edges sit near f0 / Q apart: find them by bisection on either side.
  const edge = (low: number, high: number, rising: boolean) => {
    for (let i = 0; i < 60; i++) { const mid = (low + high) / 2; if ((notchResponse(c, mid).gain < Math.SQRT1_2) === rising) low = mid; else high = mid }
    return (low + high) / 2
  }
  const width = edge(120, 499, true) - edge(1, 120, false)
  expect(Math.abs(width - 120 / 3) / (120 / 3)).toBeLessThan(0.1)
})

test('a 120 Hz vibration on a 5 Hz rate signal is removed after the filter settles', () => {
  const filter = createNotchFilter(designNotch({ sampleHz: 1000, centerHz: 120, q: 3 }))
  let worst = 0
  for (let i = 0; i < 2000; i++) {
    const t = i / 1000, slow = 0.2 * Math.sin(2 * Math.PI * 5 * t), y = filter.step(slow + 0.5 * Math.sin(2 * Math.PI * 120 * t))
    const expected = notchResponse(filter.coefficients, 5)
    if (i > 500) worst = Math.max(worst, Math.abs(y - 0.2 * expected.gain * Math.sin(2 * Math.PI * 5 * t + expected.phaseRad)))
  }
  // Under 0.2% of the 0.5 rad/s vibration survives.
  expect(worst).toBeLessThan(0.001)
})

test('the notch costs phase in the control band, reported for margin checks', () => {
  const c = designNotch({ sampleHz: 1000, centerHz: 120, q: 3 })
  const at10 = notchResponse(c, 10), at40 = notchResponse(c, 40)
  expect(at10.phaseRad).toBeLessThan(0)
  expect(at40.phaseRad).toBeLessThan(at10.phaseRad)
  expect(-at10.phaseRad).toBeLessThan(0.06)
  // A narrower notch costs less phase at the same frequency.
  expect(-notchResponse(designNotch({ sampleHz: 1000, centerHz: 120, q: 8 }), 40).phaseRad).toBeLessThan(-at40.phaseRad)
})

test('a dynamic notch follows motor speed, holds its floor and rejects a moving tone', () => {
  const notch = createDynamicNotch({ sampleHz: 1000, q: 4, harmonic: 2, minimumHz: 60 })
  expect(notch.centerFor(0)).toBe(60)
  expect(notch.centerFor(2 * Math.PI * 80)).toBeCloseTo(160, 9)
  expect(notch.centerFor(1e6)).toBeLessThan(450)
  // Motor speed ramps 50..90 rev/s over 2 s; the tone at twice rotation follows it.
  let phase = 0, worst = 0
  for (let i = 0; i < 2000; i++) {
    const revS = 50 + 20 * i / 1000, motorRadS = 2 * Math.PI * revS
    phase += 2 * Math.PI * 2 * revS / 1000
    const y = notch.step(0.5 * Math.sin(phase), motorRadS)
    if (i > 300) worst = Math.max(worst, Math.abs(y))
  }
  expect(worst).toBeLessThan(0.05)
  expect(() => createDynamicNotch({ sampleHz: 1000, q: 4, harmonic: 5, minimumHz: 60 })).toThrow('Invalid dynamic notch')
  expect(() => designNotch({ sampleHz: 1000, centerHz: 460, q: 3 })).toThrow('Invalid notch')
})
