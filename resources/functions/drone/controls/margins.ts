import { liftControlGains } from './lift-controller'
import { multirotorModel } from './model'

/**
 * Independent linear reference for one attitude axis of the simulated quad-X cascade.
 *
 * The plant is the declared motor first-order torque lag, rigid-body inertia with angular drag and
 * the angle integrator, discretized exactly with a zero-order hold at the 20 ms control period. The
 * controller is the bounded rate PID difference equation (derivative on the filtered measurement,
 * conditional integral, no saturation) and the linearized attitude gain: 8 rad/s per quaternion
 * error component is 4 rad/s per radian. The rate and attitude estimate are the IMU sample of an
 * earlier tick. It never calls the nonlinear physics or the controller, and assumes the outer
 * velocity and position loops are much slower than this one.
 */
export const controlMarginModel = Object.freeze({
  version: 'multirotor-axis-margins-v1',
  imuPeriodMs: 20,
  baseDeliveryMs: 4,
  /** The controller refuses a rate or attitude sample older than this. */
  maximumSampleAgeMs: 60,
})

export type ControlAxis = 'roll' | 'pitch' | 'yaw'
export interface MarginOptions {
  sensorDelayMs: number
  rateGainScale?: number
  /**
   * Yaw only. Rotor inertia over the slope of reaction torque with rotor speed, in seconds. Speeding a
   * rotor up pushes the body before thrust follows, so the torque gains a lead. Omitted means none.
   */
  rotorLeadS?: number
}
export interface Complex { re: number, im: number }

function axisIndex(axis: ControlAxis): 0 | 1 | 2 {
  if (axis === 'roll') return 0
  if (axis === 'pitch') return 1
  if (axis === 'yaw') return 2
  throw new RangeError(`Invalid control axis: ${String(axis)}`)
}

/** Control periods between IMU capture and the first control tick that can use the sample. */
export function measurementPeriods(sensorDelayMs: number): number {
  if (!Number.isInteger(sensorDelayMs) || sensorDelayMs < 0 || sensorDelayMs > 200) throw new RangeError('Sensor delay must be an integer 0..200 ms')
  const periods = Math.ceil((controlMarginModel.baseDeliveryMs + sensorDelayMs) / controlMarginModel.imuPeriodMs)
  if (periods * controlMarginModel.imuPeriodMs > controlMarginModel.maximumSampleAgeMs) throw new RangeError('The controller refuses samples this old')
  return periods
}

function multiply(a: number[], b: number[], n: number): number[] {
  const out = Array.from({ length: n * n }, () => 0)
  for (let i = 0; i < n; i++) for (let k = 0; k < n; k++) {
    const v = a[i * n + k]!
    if (v === 0) continue
    for (let j = 0; j < n; j++) out[i * n + j]! += v * b[k * n + j]!
  }
  return out
}

/** Matrix exponential by scaling and squaring with a Taylor series. */
function expm(a: number[], n: number): number[] {
  const norm = Math.max(...Array.from({ length: n }, (_, i) => a.slice(i * n, i * n + n).reduce((s, v) => s + Math.abs(v), 0)))
  const squarings = Math.max(0, Math.ceil(Math.log2(norm)) + 4)
  const scaled = a.map(v => v / 2 ** squarings)
  let term: number[] = Array.from({ length: n * n }, (_, i) => i % (n + 1) === 0 ? 1 : 0)
  let sum = [...term]
  for (let k = 1; k <= 24; k++) {
    term = multiply(term, scaled, n).map(v => v / k)
    sum = sum.map((v, i) => v + term[i]!)
  }
  for (let i = 0; i < squarings; i++) sum = multiply(sum, sum, n)
  return sum
}

/** Exact zero-order-hold discretization of [torque, rate, angle] driven by the torque command. */
export function discreteAxisPlant(axis: ControlAxis, periodS: number = liftControlGains.controlPeriodS, rotorLeadS = 0) {
  const idx = axisIndex(axis)
  if (!Number.isFinite(periodS) || periodS <= 0 || periodS > 1) throw new RangeError('Discrete axis period must be finite and in (0, 1] s')
  if (!Number.isFinite(rotorLeadS) || rotorLeadS < 0 || rotorLeadS > 2 || rotorLeadS > 0 && axis !== 'yaw') throw new RangeError('Rotor lead applies to yaw, 0..2 s')
  const inertia = multirotorModel.inertiaKgM2[idx]!, lag = multirotorModel.motorTimeConstantS, drag = multirotorModel.angularDragNms
  const kick = rotorLeadS / lag
  // Augmented [A B; 0 0] so one exponential gives both Phi and Gamma.
  const a = [
    -1 / lag, 0, 0, 1 / lag,
    (1 - kick) / inertia, -drag / inertia, 0, kick / inertia,
    0, 1, 0, 0,
    0, 0, 0, 0,
  ].map(v => v * periodS)
  const e = expm(a, 4)
  return { phi: [0, 1, 2].flatMap(i => [e[i * 4]!, e[i * 4 + 1]!, e[i * 4 + 2]!]), gamma: [e[3]!, e[7]!, e[11]!] }
}

function axisController(axis: ControlAxis, options: MarginOptions) {
  const scale = options.rateGainScale ?? 1
  if (!Number.isFinite(scale) || scale <= 0 || scale > 100) throw new RangeError('Invalid rate gain scale')
  const g = liftControlGains.rate[axisIndex(axis)]!, period = liftControlGains.controlPeriodS
  return { kp: g.kp * scale, ki: g.ki * scale, kd: g.kd * scale, alpha: period / (g.derivativeTauS + period), attitude: liftControlGains.attitude / 2, period, delay: measurementPeriods(options.sensorDelayMs) }
}

interface DiscreteAxisPlant { phi: number[], gamma: number[] }
type AxisControllerParams = ReturnType<typeof axisController>

function closedLoopMatrixFromPlant(c: AxisControllerParams, { phi, gamma }: DiscreteAxisPlant) {
  const blocks = c.delay + 2, size = 3 * blocks + 2, der = 3 * blocks, int = der + 1
  const m = Array.from({ length: size * size }, () => 0)
  // Linear controller rows over the state: e, derivative and u.
  const row = () => Array.from({ length: size }, () => 0)
  const e = row(), d = row(), u = row()
  e[3 * c.delay + 2] = -c.attitude
  e[3 * c.delay + 1] = -1
  d[der] = 1 - c.alpha
  d[3 * c.delay + 1] = c.alpha / c.period
  d[3 * (c.delay + 1) + 1] = -c.alpha / c.period
  const integral = row()
  integral[int] = 1
  for (let j = 0; j < size; j++) integral[j]! += c.ki * c.period * e[j]!
  for (let j = 0; j < size; j++) u[j] = c.kp * e[j]! + integral[j]! - c.kd * d[j]!
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) m[i * size + j] = phi[i * 3 + j]!
    for (let j = 0; j < size; j++) m[i * size + j]! += gamma[i]! * u[j]!
  }
  for (let b = 1; b < blocks; b++) for (let i = 0; i < 3; i++) m[(3 * b + i) * size + 3 * (b - 1) + i] = 1
  for (let j = 0; j < size; j++) { m[der * size + j] = d[j]!; m[int * size + j] = integral[j]! }
  return { matrix: m, size }
}

/**
 * Closed-loop state transition. State: plant x[k], x[k-1] .. x[k-N-1] (three each), the previous
 * filtered derivative and the integral. The controller reads x[k-N] and x[k-N-1].
 */
export function closedLoopMatrix(axis: ControlAxis, options: MarginOptions) {
  const c = axisController(axis, options), plant = discreteAxisPlant(axis, c.period, options.rotorLeadS)
  return closedLoopMatrixFromPlant(c, plant)
}

/** Spectral radius by Gelfand's formula with normalized repeated squaring. */
export function spectralRadius(matrix: number[], size: number, squarings = 16): number {
  if (!Number.isSafeInteger(size) || size < 1 || !Array.isArray(matrix) || matrix.length !== size * size || !matrix.every(Number.isFinite)
    || !Number.isSafeInteger(squarings) || squarings < 1 || squarings > 30) {
    throw new RangeError('Invalid spectral radius matrix or parameters')
  }
  const maxAbs = (values: readonly number[]) => {
    let best = 0
    for (let i = 0; i < values.length; i++) {
      const mag = Math.abs(values[i]!)
      if (mag > best) best = mag
    }
    return best
  }
  const initialNorm = maxAbs(matrix)
  if (initialNorm === 0) return 0
  let a = matrix.map(v => v / initialNorm)
  let log = Math.log(initialNorm)
  for (let i = 0; i < squarings; i++) {
    a = multiply(a, a, size)
    const norm = maxAbs(a)
    if (norm === 0) return 0
    a = a.map(v => v / norm)
    log = 2 * log + Math.log(norm)
  }
  return Math.exp(log / 2 ** squarings)
}

const cx = (re: number, im = 0): Complex => ({ re, im })
const add = (a: Complex, b: Complex): Complex => cx(a.re + b.re, a.im + b.im)
const sub = (a: Complex, b: Complex): Complex => cx(a.re - b.re, a.im - b.im)
const mul = (a: Complex, b: Complex): Complex => cx(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re)
const div = (a: Complex, b: Complex): Complex => {
  const d = b.re * b.re + b.im * b.im
  if (!(d > 0)) throw new RangeError('Singular complex division in frequency response')
  return cx((a.re * b.re + a.im * b.im) / d, (a.im * b.re - a.re * b.im) / d)
}
const scale = (a: Complex, s: number): Complex => cx(a.re * s, a.im * s)

/** Solve a complex 3 x 3 system by Cramer's rule. */
function solve3(m: Complex[], b: Complex[]): Complex[] {
  const det = (q: Complex[]) => sub(add(mul(q[0]!, sub(mul(q[4]!, q[8]!), mul(q[5]!, q[7]!))), mul(q[2]!, sub(mul(q[3]!, q[7]!), mul(q[4]!, q[6]!)))), mul(q[1]!, sub(mul(q[3]!, q[8]!), mul(q[5]!, q[6]!))))
  const d = det(m)
  return [0, 1, 2].map(col => div(det(m.map((v, i) => i % 3 === col ? b[Math.floor(i / 3)]! : v)), d))
}

function loopResponseFromPlant(c: AxisControllerParams, { phi, gamma }: DiscreteAxisPlant, omegaRadS: number): Complex {
  const z = cx(Math.cos(omegaRadS * c.period), Math.sin(omegaRadS * c.period)), zi = div(cx(1), z)
  const system = new Array<Complex>(9)
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) system[i * 3 + j] = sub(i === j ? z : cx(0), cx(phi[i * 3 + j]!))
  const x = solve3(system, gamma.map(v => cx(v)))
  let delay = cx(1)
  for (let k = 0; k < c.delay; k++) delay = mul(delay, zi)
  const rate = mul(x[1]!, delay), angle = mul(x[2]!, delay)
  const pi = add(cx(c.kp), div(cx(c.ki * c.period), sub(cx(1), zi)))
  const derivative = div(scale(sub(cx(1), zi), c.alpha / c.period), sub(cx(1), scale(zi, 1 - c.alpha)))
  return add(mul(pi, add(rate, scale(angle, c.attitude))), mul(scale(derivative, c.kd), rate))
}

/** Loop transfer broken at the torque command; the closed loop is stable when 1 + L has no zeros outside the unit circle. */
export function loopResponse(axis: ControlAxis, options: MarginOptions, omegaRadS: number): Complex {
  const c = axisController(axis, options), plant = discreteAxisPlant(axis, c.period, options.rotorLeadS)
  if (!Number.isFinite(omegaRadS) || omegaRadS <= 0 || omegaRadS > Math.PI / c.period) {
    throw new RangeError('Frequency omegaRadS must be finite and in (0, Nyquist]')
  }
  return loopResponseFromPlant(c, plant, omegaRadS)
}

export interface AxisMargins {
  axis: ControlAxis
  sensorDelayMs: number
  samplePeriods: number
  rateGainScale: number
  spectralRadius: number
  stable: boolean
  gainCrossoverRadS: number | null
  phaseMarginDeg: number | null
  /** Extra pure delay at the gain crossover before the phase margin is used up. */
  delayMarginMs: number | null
  phaseCrossoverRadS: number | null
  /** Factor by which the rate gains may grow before instability, from the frequency response. */
  upperGainMargin: number | null
  /** The same limit found independently by bisection on the closed-loop spectral radius. */
  criticalRateGainScale: number
}

/** Classical margins from the frequency response and the critical gain from the closed-loop matrix. */
export function axisMargins(axis: ControlAxis, options: MarginOptions): AxisMargins {
  const rateGainScale = options.rateGainScale ?? 1
  const c = axisController(axis, options)
  const plant = discreteAxisPlant(axis, c.period, options.rotorLeadS)
  const nyquist = Math.PI / c.period, points = 6000
  const span = nyquist * 0.999 / 0.05
  const omega = Array.from({ length: points }, (_, i) => 0.05 * span ** (i / (points - 1)))
  const response = omega.map(w => loopResponseFromPlant(c, plant, w))
  // Unwrap the phase from low frequency.
  const phase: number[] = []
  for (const [i, l] of response.entries()) {
    const raw = Math.atan2(l.im, l.re)
    if (i === 0) { phase.push(raw); continue }
    let next = raw
    while (next - phase[i - 1]! > Math.PI) next -= 2 * Math.PI
    while (next - phase[i - 1]! < -Math.PI) next += 2 * Math.PI
    phase.push(next)
  }
  const magnitude = response.map(l => Math.hypot(l.re, l.im))
  const crossing = (values: number[], target: number) => {
    for (let i = values.length - 2; i >= 0; i--) {
      if ((values[i]! - target) * (values[i + 1]! - target) <= 0) {
        const denom = values[i + 1]! - values[i]!
        const t = denom === 0 ? 0 : (target - values[i]!) / denom
        const ratio = omega[i + 1]! / omega[i]!
        return { index: i, omega: omega[i]! * ratio ** t, t }
      }
    }
    return null
  }
  // Highest-frequency gain crossover and the -180 degree phase crossover above it.
  const gain = crossing(magnitude, 1)
  let phaseMarginDeg: number | null = null, delayMarginMs: number | null = null
  if (gain) {
    const p = phase[gain.index]! + gain.t * (phase[gain.index + 1]! - phase[gain.index]!)
    const turns = Math.round((p + Math.PI) / (2 * Math.PI))
    phaseMarginDeg = (p - turns * 2 * Math.PI + Math.PI) * 180 / Math.PI
    delayMarginMs = phaseMarginDeg * Math.PI / 180 / gain.omega * 1000
  }
  const radius = (s: number) => { const m = closedLoopMatrixFromPlant(axisController(axis, { ...options, rateGainScale: s }), plant); return spectralRadius(m.matrix, m.size) }
  const own = radius(rateGainScale)
  let phaseCrossoverRadS: number | null = null, upperGainMargin: number | null = null
  for (let i = 0; i < points - 1; i++) {
    const a = response[i]!, b = response[i + 1]!
    if (a.im * b.im > 0) continue
    // For stable conditionally-stable PID loops, ignore low-frequency crossings below gain crossover
    // (lower gain margin); for unstable loops (own >= 1), search all frequencies so |L| >= 1 crossings are captured.
    if (own < 1 && omega[i]! < (gain?.omega ?? 0)) continue
    const denom = a.im - b.im
    const t = denom === 0 ? 0 : a.im / denom, re = a.re + t * (b.re - a.re), im = 0
    if (re >= 0) continue
    const margin = 1 / Math.hypot(re, im)
    const ratio = omega[i + 1]! / omega[i]!
    if (margin > 0 && (upperGainMargin === null || margin < upperGainMargin)) { upperGainMargin = margin; phaseCrossoverRadS = omega[i]! * ratio ** t }
  }
  let criticalRateGainScale = rateGainScale
  if (own < 1) {
    let low = rateGainScale, high = rateGainScale
    while (radius(high) < 1 && high < 64) high *= 1.5
    if (radius(high) < 1) {
      criticalRateGainScale = Number.POSITIVE_INFINITY
    }
    else {
      for (let i = 0; i < 40; i++) {
        const mid = (low + high) / 2
        if (radius(mid) < 1) low = mid
        else high = mid
      }
      criticalRateGainScale = (low + high) / 2
    }
  }
  else {
    let low = rateGainScale / 2
    const high = rateGainScale
    while (low > 1e-4 && radius(low) >= 1) low /= 2
    if (radius(low) >= 1) {
      criticalRateGainScale = 0
    }
    else {
      let lo = low, hi = high
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2
        if (radius(mid) < 1) lo = mid
        else hi = mid
      }
      criticalRateGainScale = (lo + hi) / 2
    }
  }
  return {
    axis,
    sensorDelayMs: options.sensorDelayMs,
    samplePeriods: c.delay,
    rateGainScale,
    spectralRadius: own,
    stable: own < 1,
    gainCrossoverRadS: gain?.omega ?? null,
    phaseMarginDeg,
    delayMarginMs,
    phaseCrossoverRadS,
    upperGainMargin,
    criticalRateGainScale,
  }
}

export interface CascadeOptions extends MarginOptions {
  /** Simulated airframe inertia over the nominal inertia the controller was tuned for, 0.25..4. */
  inertiaScale?: number
}

/**
 * Independent linear reference for the whole horizontal cascade of one tilt axis: position error to
 * velocity command (gain 1), the velocity PID, small-angle tilt command a/g, the attitude gain and the
 * rate PID, closed around motor lag, inertia, the tilt angle and translational drag.
 *
 * The rate and attitude estimate use the same IMU sample age as `closedLoopMatrix`. Position and
 * velocity are the estimate at the control tick, an optimistic assumption. Speed, acceleration, tilt and
 * rate limits are omitted, so a linear instability appears in the nonlinear model as a bounded limit
 * cycle rather than divergence.
 */
export function cascadeClosedLoopMatrix(axis: 'roll' | 'pitch', options: CascadeOptions) {
  if (axis !== 'roll' && axis !== 'pitch') throw new RangeError(`Invalid horizontal cascade axis: ${String(axis)}`)
  const inertiaScale = options.inertiaScale ?? 1
  if (!Number.isFinite(inertiaScale) || inertiaScale < 0.25 || inertiaScale > 4) throw new RangeError('Invalid inertia scale')
  const c = axisController(axis, options), period = c.period, index = axisIndex(axis)
  const inertia = multirotorModel.inertiaKgM2[index]! * inertiaScale, lag = multirotorModel.motorTimeConstantS, drag = multirotorModel.angularDragNms
  const gravity = multirotorModel.gravityMps2, translationalDrag = multirotorModel.linearDragKgPerS / multirotorModel.massKg
  // Roll tilts thrust toward +east; pitch tilts it toward -north. The command uses the same sign, so the
  // loop is identical, but the reference keeps the physical signs explicit.
  const sign = axis === 'roll' ? 1 : -1
  // Plant [torque, rate, angle, velocity, position] with the torque command appended for the ZOH.
  const n = 5, aug = n + 1, a = Array.from({ length: aug * aug }, () => 0)
  const set = (i: number, j: number, v: number) => { a[i * aug + j] = v * period }
  set(0, 0, -1 / lag); set(0, 5, 1 / lag); set(1, 0, 1 / inertia); set(1, 1, -drag / inertia); set(2, 1, 1)
  set(3, 2, sign * gravity); set(3, 3, -translationalDrag); set(4, 3, 1)
  const e = expm(a, aug)
  const blocks = c.delay + 2, size = n * blocks + 3, der = n * blocks, rateIntegral = der + 1, velocityIntegral = der + 2
  const row = () => Array.from({ length: size }, () => 0), x = (block: number, i: number) => n * block + i
  const velocityGains = liftControlGains.velocity
  // Velocity error for a zero position target: -position - velocity, from the current estimate.
  const velocityError = row()
  velocityError[x(0, 4)] = -1
  velocityError[x(0, 3)] = -1
  const nextVelocityIntegral = row()
  nextVelocityIntegral[velocityIntegral] = 1
  for (let j = 0; j < size; j++) nextVelocityIntegral[j]! += velocityGains.ki * period * velocityError[j]!
  const rateError = row()
  for (let j = 0; j < size; j++) rateError[j] = c.attitude * sign * (velocityGains.kp * velocityError[j]! + nextVelocityIntegral[j]!) / gravity
  rateError[x(c.delay, 2)]! -= c.attitude
  rateError[x(c.delay, 1)]! -= 1
  const derivative = row()
  derivative[der] = 1 - c.alpha
  derivative[x(c.delay, 1)]! += c.alpha / period
  derivative[x(c.delay + 1, 1)]! -= c.alpha / period
  const nextRateIntegral = row()
  nextRateIntegral[rateIntegral] = 1
  for (let j = 0; j < size; j++) nextRateIntegral[j]! += c.ki * period * rateError[j]!
  const u = row()
  for (let j = 0; j < size; j++) u[j] = c.kp * rateError[j]! + nextRateIntegral[j]! - c.kd * derivative[j]!
  const m = Array.from({ length: size * size }, () => 0)
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) m[i * size + j] = e[i * aug + j]!
    for (let j = 0; j < size; j++) m[i * size + j]! += e[i * aug + 5]! * u[j]!
  }
  for (let b = 1; b < blocks; b++) for (let i = 0; i < n; i++) m[(n * b + i) * size + n * (b - 1) + i] = 1
  for (let j = 0; j < size; j++) { m[der * size + j] = derivative[j]!; m[rateIntegral * size + j] = nextRateIntegral[j]!; m[velocityIntegral * size + j] = nextVelocityIntegral[j]! }
  return { matrix: m, size }
}

/**
 * The stable inertia-scale interval around the nominal airframe, by bisection from 1 in each direction.
 * Less inertia raises the effective rate loop gain toward its upper gain margin; more inertia slows the
 * attitude response until the outer velocity loop destabilizes it. Bounds at 0.25 or 4 mean none was found.
 */
export function inertiaStabilityRange(axis: 'roll' | 'pitch', options: MarginOptions): { lower: number, upper: number } {
  const stable = (inertiaScale: number) => { const { matrix, size } = cascadeClosedLoopMatrix(axis, { ...options, inertiaScale }); return spectralRadius(matrix, size) < 1 }
  if (!stable(1)) throw new RangeError('The nominal cascade is not stable at this delay')
  const search = (inside: number, outside: number) => {
    if (stable(outside)) return outside
    for (let i = 0; i < 40; i++) { const mid = (inside + outside) / 2; if (stable(mid)) inside = mid; else outside = mid }
    return (inside + outside) / 2
  }
  return { lower: search(1, 0.25), upper: search(1, 4) }
}
