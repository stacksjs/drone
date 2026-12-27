import type { SensorVector } from '../sensors/types'

/**
 * Declared rate doublet: on each axis in turn, a positive then a negative body-rate step added to the
 * rate setpoint, then a rest. Roll, pitch and yaw follow each other from `startMs`.
 */
export const rateDoubletV1 = Object.freeze({ startMs: 6000, amplitudeRadS: Object.freeze([0.6, 0.6, 0.4] as const), halfMs: 250, restMs: 1500, maxTiltRad: 0.3 })

function validateDoubletSchedule(schedule: typeof rateDoubletV1) {
  if (!schedule || typeof schedule !== 'object'
    || !Number.isFinite(schedule.startMs) || schedule.startMs < 0
    || !Number.isFinite(schedule.halfMs) || schedule.halfMs <= 0
    || !Number.isFinite(schedule.restMs) || schedule.restMs < 0
    || !Array.isArray(schedule.amplitudeRadS) || schedule.amplitudeRadS.length !== 3
    || !schedule.amplitudeRadS.every(a => Number.isFinite(a) && a > 0)) {
    throw new RangeError('Invalid rate doublet schedule')
  }
}

/** Rate setpoint excitation at a time, or zeros outside the doublets. */
export function rateDoublet(nowMs: number, schedule = rateDoubletV1): SensorVector {
  if (!Number.isFinite(nowMs)) throw new RangeError('Invalid doublet timestamp')
  validateDoubletSchedule(schedule)
  const excitation: SensorVector = [0, 0, 0], axisMs = 2 * schedule.halfMs + schedule.restMs, elapsed = nowMs - schedule.startMs
  if (elapsed < 0 || elapsed >= 3 * axisMs) return excitation
  const axis = Math.floor(elapsed / axisMs), within = elapsed - axis * axisMs
  if (within < schedule.halfMs) excitation[axis] = schedule.amplitudeRadS[axis]!
  else if (within < 2 * schedule.halfMs) excitation[axis] = -schedule.amplitudeRadS[axis]!
  return excitation
}

/** Window of an axis's doublet plus its rest, where that axis's samples are fitted. */
export function rateDoubletWindow(axis: number, schedule = rateDoubletV1): [number, number] {
  if (!Number.isInteger(axis) || axis < 0 || axis > 2) throw new RangeError('Invalid rate doublet axis')
  validateDoubletSchedule(schedule)
  const axisMs = 2 * schedule.halfMs + schedule.restMs, start = schedule.startMs + axis * axisMs
  return [start, start + axisMs]
}

export interface RateIdentificationSample { controlAtMs: number, rateCapturedAtMs: number, angularRateRadS: SensorVector, achievedTorqueNm: SensorVector }

export interface RateAxisFit { inertiaKgM2: number, dampingNms: number, biasNm: number, samples: number, rSquared: number }

function solve3(matrix: number[][], vector: number[]): number[] | null {
  // Gaussian elimination with partial pivoting on a 3 by 3 normal system.
  const m: number[][] = []
  for (let i = 0; i < 3; i++) m.push([...matrix[i]!, vector[i]!])
  for (let c = 0; c < 3; c++) {
    let pivot = c
    for (let r = c + 1; r < 3; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[pivot]![c]!)) pivot = r
    if (Math.abs(m[pivot]![c]!) < 1e-12) return null
    const swap = m[c]!
    m[c] = m[pivot]!
    m[pivot] = swap
    for (let r = 0; r < 3; r++) {
      if (r === c) continue
      const row = m[r]!, f = row[c]! / m[c]![c]!
      for (let k = c; k < 4; k++) row[k] = row[k]! - f * m[c]![k]!
    }
  }
  return [0, 1, 2].map(i => m[i]![3]! / m[i]![i]!)
}

/**
 * Least-squares rate model per axis: torque = I * rate change + damping * rate + bias. The torque acting
 * over each gyro interval is the allocated torque through a first-order motor model, looked up at the
 * interval midpoint in capture time, as the disturbance observer does, so sensor delay does not bias it.
 */
export function identifyRateAxes(samplesInput: RateIdentificationSample[], options: { motorTimeConstantS: number, schedule?: typeof rateDoubletV1 }): RateAxisFit[] {
  const samples = structuredClone(samplesInput), schedule = options.schedule ?? rateDoubletV1
  if (!Array.isArray(samples) || samples.length < 20 || !Number.isFinite(options.motorTimeConstantS) || options.motorTimeConstantS <= 0 || options.motorTimeConstantS > 0.5) throw new RangeError('Rate identification needs at least 20 samples and a 0..0.5 s motor time constant')
  // Motor torque history on the controller clock.
  const history: { atMs: number, torqueNm: SensorVector }[] = []
  let motor: SensorVector = [0, 0, 0], previousAt: number | null = null
  for (const s of samples) {
    if (!s || typeof s !== 'object' || !Array.isArray(s.angularRateRadS) || !Array.isArray(s.achievedTorqueNm)
      || ![s.controlAtMs, s.rateCapturedAtMs].every(Number.isFinite) || s.angularRateRadS.length !== 3 || s.achievedTorqueNm.length !== 3
      || ![...s.angularRateRadS, ...s.achievedTorqueNm].every(Number.isFinite) || (previousAt !== null && s.controlAtMs <= previousAt)) {
      throw new RangeError('Invalid rate identification sample')
    }
    if (previousAt === null) {
      motor = [...s.achievedTorqueNm] as SensorVector
    }
    else {
      const dt = (s.controlAtMs - previousAt) / 1000, blend = 1 - Math.exp(-dt / options.motorTimeConstantS)
      motor = motor.map((n, i) => n + (s.achievedTorqueNm[i]! - n) * blend) as SensorVector
    }
    history.push({ atMs: s.controlAtMs, torqueNm: [...motor] as SensorVector }); previousAt = s.controlAtMs
  }
  const torqueAt = (atMs: number) => {
    let lo = 0, hi = history.length - 1, found = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (history[mid]!.atMs <= atMs) { found = mid; lo = mid + 1 }
      else hi = mid - 1
    }
    return found >= 0 ? history[found]!.torqueNm : null
  }
  return [0, 1, 2].map((axis) => {
    const [from, to] = rateDoubletWindow(axis, schedule)
    const rows: { x: [number, number, number], y: number }[] = []
    for (let k = 1; k < samples.length; k++) {
      const a = samples[k - 1]!, b = samples[k]!, interval = (b.rateCapturedAtMs - a.rateCapturedAtMs) / 1000
      if (interval <= 0 || interval > 0.08 || b.rateCapturedAtMs < from || a.rateCapturedAtMs > to) continue
      const torque = torqueAt((a.rateCapturedAtMs + b.rateCapturedAtMs) / 2)
      if (!torque) continue
      rows.push({ x: [(b.angularRateRadS[axis]! - a.angularRateRadS[axis]!) / interval, (a.angularRateRadS[axis]! + b.angularRateRadS[axis]!) / 2, 1], y: torque[axis]! })
    }
    const normal = [0, 1, 2].map(i => [0, 1, 2].map(j => rows.reduce((sum, r) => sum + r.x[i]! * r.x[j]!, 0)))
    const rhs = [0, 1, 2].map(i => rows.reduce((sum, r) => sum + r.x[i]! * r.y, 0))
    const solution = rows.length >= 10 ? solve3(normal, rhs) : null
    if (!solution) return { inertiaKgM2: Number.NaN, dampingNms: Number.NaN, biasNm: Number.NaN, samples: rows.length, rSquared: 0 }
    const mean = rows.reduce((sum, r) => sum + r.y, 0) / rows.length
    const residual = rows.reduce((sum, r) => sum + (r.y - (solution[0]! * r.x[0] + solution[1]! * r.x[1] + solution[2]!)) ** 2, 0)
    const total = rows.reduce((sum, r) => sum + (r.y - mean) ** 2, 0)
    return { inertiaKgM2: solution[0]!, dampingNms: solution[1]!, biasNm: solution[2]!, samples: rows.length, rSquared: total > 0 ? 1 - residual / total : 0 }
  })
}

export const rateAutotuneLimits = Object.freeze({ minimumRSquared: 0.8, scale: [0.5, 2.5] as const })

/**
 * Recommended rate gain scale: identified roll and pitch inertia over nominal, averaged. Refused when
 * either fit is poor or the two axes disagree by more than a third, rather than clamped into a guess.
 */
export function recommendRateGainScale(fits: RateAxisFit[], nominalInertiaKgM2: readonly number[]): { scale: number } | { refused: string } {
  if (fits.length !== 3 || nominalInertiaKgM2.length !== 3 || !nominalInertiaKgM2.every(n => typeof n === 'number' && Number.isFinite(n) && n > 0)) {
    throw new RangeError('Rate autotune needs three axis fits and positive finite nominal inertia')
  }
  const ratios: number[] = []
  for (const axis of [0, 1]) {
    const fit = fits[axis]!
    if (!Number.isFinite(fit.inertiaKgM2) || !(fit.inertiaKgM2 > 0) || !(fit.rSquared >= rateAutotuneLimits.minimumRSquared)) return { refused: `axis-${axis}-fit-quality` }
    ratios.push(fit.inertiaKgM2 / nominalInertiaKgM2[axis]!)
  }
  if (!(Math.abs(ratios[0]! - ratios[1]!) <= Math.max(ratios[0]!, ratios[1]!) / 3)) return { refused: 'roll-pitch-disagreement' }
  const scale = (ratios[0]! + ratios[1]!) / 2
  if (!(scale >= rateAutotuneLimits.scale[0] && scale <= rateAutotuneLimits.scale[1])) return { refused: 'scale-outside-envelope' }
  return { scale }
}
