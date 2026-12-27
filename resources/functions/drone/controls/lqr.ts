import type { ControlAxis } from './margins'
import { discreteAxisPlant, measurementPeriods, spectralRadius } from './margins'
import { liftControlGains } from './lift-controller'

/**
 * Per-axis discrete LQR attitude law. The design model is the exact zero-order-hold axis plant
 * [motor torque, rate, angle] used by the margin model, augmented with the integral of the angle:
 * iota[k+1] = iota[k] + T angle[k]. The law is u = -K [torque, rate, angle, iota], where torque is the
 * controller's own first-order model of the commanded torque, and rate and angle are measured.
 *
 * The weights are declared, chosen so the roll and pitch loops land near the recorded cascade's
 * response, not tuned on flight data. The design ignores measurement delay; `lqrDelayStability`
 * checks the closed loop with it.
 */
export const lqrWeights = Object.freeze({
  /** State weights on [torque, rate, angle, angle integral], and the torque input weight. */
  q: Object.freeze([0, 0.02, 1, 2] as const),
  r: 4,
})

type Axis4 = [number, number, number, number]

/** Discrete design model: A (4x4, row major) and B (4) at the control period. */
export function lqrDesignModel(axis: ControlAxis, periodS: number = liftControlGains.controlPeriodS) {
  const { phi, gamma } = discreteAxisPlant(axis, periodS)
  const a: number[] = []
  for (let i = 0; i < 3; i++) a.push(phi[i * 3]!, phi[i * 3 + 1]!, phi[i * 3 + 2]!, 0)
  a.push(0, 0, periodS, 1)
  return { a, b: [gamma[0]!, gamma[1]!, gamma[2]!, 0] }
}

/**
 * Steady-state gain of the discrete Riccati recursion for a single input. Iterates
 * P = Q + A'PA - A'PB (R + B'PB)^-1 B'PA to a relative change below 1e-12.
 */
export function discreteLqrGain(a: readonly number[], b: readonly number[], q: readonly number[], r: number): { gain: number[], cost: number[], iterations: number } {
  const n = b.length
  if (a.length !== n * n || q.length !== n || !(r > 0) || ![...a, ...b, ...q].every(Number.isFinite) || q.some(v => v < 0)) throw new RangeError('Invalid LQR problem')
  let p = new Float64Array(n * n)
  let next = new Float64Array(n * n)
  const pa = new Float64Array(n * n)
  const pb = new Float64Array(n)
  const bpa = new Float64Array(n)
  const gain = new Float64Array(n)
  for (let i = 0; i < n; i++) p[i * n + i] = q[i]!
  for (let iteration = 1; iteration <= 100000; iteration++) {
    // PA and PB, then B'PB and B'PA.
    for (let i = 0; i < n; i++) {
      const iOff = i * n
      let sPb = 0
      for (let m = 0; m < n; m++) sPb += p[iOff + m]! * b[m]!
      pb[i] = sPb
      for (let j = 0; j < n; j++) {
        let sPa = 0
        for (let m = 0; m < n; m++) sPa += p[iOff + m]! * a[m * n + j]!
        pa[iOff + j] = sPa
      }
    }
    let bpb = 0
    for (let i = 0; i < n; i++) bpb += b[i]! * pb[i]!
    const denom = r + bpb
    if (!Number.isFinite(bpb) || !(denom > 0)) throw new RangeError('LQR Riccati recursion diverged')
    for (let j = 0; j < n; j++) {
      let s = 0
      for (let m = 0; m < n; m++) s += b[m]! * pa[m * n + j]!
      bpa[j] = s
      gain[j] = s / denom
    }
    for (let i = 0; i < n; i++) {
      const iOff = i * n
      const bpaI = bpa[i]!
      for (let j = 0; j < n; j++) {
        let apa = 0
        for (let m = 0; m < n; m++) apa += a[m * n + i]! * pa[m * n + j]!
        next[iOff + j] = (i === j ? q[i]! : 0) + apa - bpaI * gain[j]!
      }
    }
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const sym = 0.5 * (next[i * n + j]! + next[j * n + i]!)
        next[i * n + j] = sym
        next[j * n + i] = sym
      }
    }
    let maxDiff = 0, maxMag = 0
    for (let k = 0; k < next.length; k++) {
      const v = next[k]!
      if (!Number.isFinite(v)) throw new RangeError('LQR Riccati recursion diverged')
      const diff = Math.abs(v - p[k]!), mag = Math.abs(v)
      if (diff > maxDiff) maxDiff = diff
      if (mag > maxMag) maxMag = mag
    }
    const change = maxDiff / Math.max(1e-300, maxMag)
    const tmp = p
    p = next
    next = tmp
    if (change < 1e-12) return { gain: Array.from(gain), cost: Array.from(p), iterations: iteration }
  }
  throw new RangeError('LQR Riccati recursion did not converge')
}

const cachedAxisGains = new Map<ControlAxis, Axis4>()

/** Declared LQR gains for an axis: [torque model, rate, angle, angle integral]. */
export function lqrAxisGain(axis: ControlAxis): Axis4 {
  const existing = cachedAxisGains.get(axis)
  if (existing) return [...existing] as Axis4
  const { a, b } = lqrDesignModel(axis)
  const solved = discreteLqrGain(a, b, lqrWeights.q, lqrWeights.r).gain as Axis4
  cachedAxisGains.set(axis, solved)
  return [...solved] as Axis4
}

/**
 * Closed loop of the LQR law on the axis plant with the measurement delay of `sensorDelayMs`, as the
 * margin model counts it. State: plant x[k] .. x[k-N] (three each), the torque model and the integral.
 * Returns the spectral radius; below 1 is stable.
 */
export function lqrDelayStability(axis: ControlAxis, sensorDelayMs: number) {
  const delay = measurementPeriods(sensorDelayMs), radius = lqrClosedLoopRadius(axis, delay)
  return { axis, sensorDelayMs, samplePeriods: delay, spectralRadius: radius, stable: radius < 1 }
}

/**
 * Largest whole number of control periods of measurement delay the LQR loop tolerates, scanning past
 * the 60 ms the controller accepts, up to 20 periods. The recorded rate PID's margin is reported in ms
 * by `axisMargins`; this is the comparable figure for the LQR law.
 */
export function lqrStableDelayPeriods(axis: ControlAxis) {
  let stable = 0
  for (let periods = 1; periods <= 20; periods++) {
    if (lqrClosedLoopRadius(axis, periods) >= 1) break
    stable = periods
  }
  return stable
}

function lqrClosedLoopRadius(axis: ControlAxis, delay: number) {
  const period = liftControlGains.controlPeriodS
  const { phi, gamma } = discreteAxisPlant(axis, period), k = lqrAxisGain(axis)
  const blocks = delay + 1, size = 3 * blocks + 2, model = 3 * blocks, integral = model + 1
  const m = Array.from({ length: size * size }, () => 0)
  // u = -(k0 torqueModel + k1 rate[k-N] + k2 angle[k-N] + k3 iota)
  const u = Array.from({ length: size }, () => 0)
  u[model] = -k[0]; u[3 * delay + 1] = -k[1]; u[3 * delay + 2] = -k[2]; u[integral] = -k[3]
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) m[i * size + j] = phi[i * 3 + j]!
    for (let j = 0; j < size; j++) m[i * size + j]! += gamma[i]! * u[j]!
  }
  for (let b = 1; b < blocks; b++) for (let i = 0; i < 3; i++) m[(3 * b + i) * size + 3 * (b - 1) + i] = 1
  // The torque model follows the first plant row with the controller's own input.
  m[model * size + model] = phi[0]!
  for (let j = 0; j < size; j++) m[model * size + j]! += gamma[0]! * u[j]!
  m[integral * size + integral] = 1
  m[integral * size + 3 * delay + 2] = period
  return spectralRadius(m, size)
}
