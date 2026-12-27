/**
 * Second-order notch filters for rate gyro signals. Coefficients follow the bilinear-transform notch
 * of R. Bristow-Johnson's Audio EQ Cookbook: with w0 = 2 pi f0 / fs and alpha = sin(w0) / (2 Q),
 *   b = [1, -2 cos w0, 1],  a = [1 + alpha, -2 cos w0, 1 - alpha],
 * normalized by a0. The gain is exactly zero at f0 and one at DC and Nyquist. The -3 dB bandwidth is
 * about f0 / Q. Every notch adds phase lag below f0, which a rate loop pays for in margin, so the
 * response is reported at any frequency for margin checks.
 */
export interface NotchCoefficients { sampleHz: number, centerHz: number, q: number, b: [number, number, number], a: [number, number] }

export function designNotch(options: { sampleHz: number, centerHz: number, q: number }): NotchCoefficients {
  const { sampleHz, centerHz, q } = options
  if (!Number.isFinite(sampleHz) || sampleHz < 50 || sampleHz > 100000 || !Number.isFinite(centerHz) || centerHz <= 0 || centerHz >= 0.45 * sampleHz || !Number.isFinite(q) || q < 0.3 || q > 50)
    throw new RangeError('Invalid notch: 50..100000 Hz sampling, center above 0 and below 0.45 of sampling, Q 0.3..50')
  const w0 = 2 * Math.PI * centerHz / sampleHz, cos = Math.cos(w0), alpha = Math.sin(w0) / (2 * q), a0 = 1 + alpha
  return { sampleHz, centerHz, q, b: [1 / a0, -2 * cos / a0, 1 / a0], a: [-2 * cos / a0, (1 - alpha) / a0] }
}

function cloneNotchCoefficients(value: NotchCoefficients): NotchCoefficients {
  if (!value || typeof value !== 'object'
    || !Number.isFinite(value.sampleHz) || value.sampleHz <= 0
    || !Number.isFinite(value.centerHz) || value.centerHz <= 0 || value.centerHz >= value.sampleHz / 2
    || !Number.isFinite(value.q) || value.q <= 0
    || !Array.isArray(value.b) || value.b.length !== 3 || !value.b.every(Number.isFinite)
    || !Array.isArray(value.a) || value.a.length !== 2 || !value.a.every(Number.isFinite)) {
    throw new RangeError('Invalid notch coefficients')
  }
  return { sampleHz: value.sampleHz, centerHz: value.centerHz, q: value.q, b: [value.b[0], value.b[1], value.b[2]], a: [value.a[0], value.a[1]] }
}

/** Gain and phase of the filter at a frequency, from H(e^jw) = (b0 + b1 z^-1 + b2 z^-2) / (1 + a1 z^-1 + a2 z^-2). */
export function notchResponse(coefficients: NotchCoefficients, hz: number): { gain: number, phaseRad: number } {
  const c = cloneNotchCoefficients(coefficients)
  if (!Number.isFinite(hz) || hz < 0 || hz > c.sampleHz / 2) throw new RangeError('Notch response frequency must lie in 0..Nyquist')
  const w = 2 * Math.PI * hz / c.sampleHz, [b0, b1, b2] = c.b, [a1, a2] = c.a
  const re = (c0: number, c1: number, c2: number) => c0 + c1 * Math.cos(w) + c2 * Math.cos(2 * w)
  const im = (c1: number, c2: number) => -c1 * Math.sin(w) - c2 * Math.sin(2 * w)
  const nr = re(b0, b1, b2), ni = im(b1, b2), dr = re(1, a1, a2), di = im(a1, a2)
  const denom = Math.hypot(dr, di)
  if (!(denom > 0)) throw new RangeError('Notch response denominator is zero')
  return { gain: Math.hypot(nr, ni) / denom, phaseRad: Math.atan2(ni * dr - nr * di, nr * dr + ni * di) }
}

/** Transposed direct form II; retuning keeps the two state values so a moving center stays continuous. */
export function createNotchFilter(initial: NotchCoefficients) {
  let c = cloneNotchCoefficients(initial), s1 = 0, s2 = 0
  return {
    step(x: number): number {
      if (!Number.isFinite(x)) throw new RangeError('Notch input must be finite')
      const y = c.b[0] * x + s1
      s1 = c.b[1] * x - c.a[0] * y + s2
      s2 = c.b[2] * x - c.a[1] * y
      return y
    },
    retune(next: NotchCoefficients) {
      const checked = cloneNotchCoefficients(next)
      if (checked.sampleHz !== c.sampleHz) throw new RangeError('A notch cannot change its sampling rate')
      c = checked
    },
    get coefficients() { return cloneNotchCoefficients(c) },
    reset() { s1 = 0; s2 = 0 },
  }
}

export interface DynamicNotchOptions {
  sampleHz: number
  q: number
  /** Multiple of the motor rotation frequency to reject: 1 for imbalance, 2 for two-blade passing. */
  harmonic: number
  minimumHz: number
}

/**
 * A notch whose center follows mean motor speed: f0 = harmonic * omega / (2 pi). Below the minimum
 * the center holds at the minimum, so a spinning-down rotor never drags the notch into the control
 * band. The center never exceeds 0.45 of the sampling rate.
 */
export function createDynamicNotch(options: DynamicNotchOptions) {
  const { sampleHz, q, harmonic, minimumHz } = options
  if (!Number.isSafeInteger(harmonic) || harmonic < 1 || harmonic > 4 || !Number.isFinite(minimumHz) || minimumHz <= 0 || minimumHz >= 0.45 * sampleHz)
    throw new RangeError('Invalid dynamic notch: harmonic 1..4 and a minimum center below 0.45 of sampling')
  const centerFor = (motorRadS: number) => Math.min(0.45 * sampleHz * (1 - 1e-9), Math.max(minimumHz, harmonic * motorRadS / (2 * Math.PI)))
  let currentCenterHz = minimumHz
  const filter = createNotchFilter(designNotch({ sampleHz, centerHz: minimumHz, q }))
  return {
    step(x: number, motorRadS: number): number {
      if (!Number.isFinite(motorRadS) || motorRadS < 0) throw new RangeError('Dynamic notch motor speed must be finite and non-negative')
      const centerHz = centerFor(motorRadS)
      if (Math.abs(centerHz - currentCenterHz) > 1e-9) {
        filter.retune(designNotch({ sampleHz, centerHz, q }))
        currentCenterHz = centerHz
      }
      return filter.step(x)
    },
    centerFor,
    reset() {
      filter.reset()
      currentCenterHz = minimumHz
      filter.retune(designNotch({ sampleHz, centerHz: minimumHz, q }))
    },
    get centerHz() { return currentCenterHz },
  }
}
