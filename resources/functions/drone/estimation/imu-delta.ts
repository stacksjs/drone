import type { SensorVector } from '../sensors/types'

/**
 * Bounded accumulation of high-rate integrated IMU increments into one navigation update.
 *
 * Many IMUs integrate rate and specific force on the device and report delta angle and delta
 * velocity per output sample. Summing those increments is anti-aliased: vibration above the
 * navigation rate integrates to zero rather than folding into a low-frequency bias as point samples
 * do. Summing alone is not enough under rotation, because body axes move during the interval. This
 * uses the recursive coning and sculling corrections of Savage, "Strapdown inertial navigation
 * integration algorithm design", AIAA JGCD 21(1) and 21(2), 1998 (one increment per minor
 * interval, previous increment as the slope estimate):
 *
 * - rotation vector  phi = alpha + beta, beta += 1/2 (alpha + dalpha_prev / 6) x dalpha
 * - velocity in the start body frame dv = nu + 1/2 alpha x nu + scul, with
 *   scul += 1/2 [(alpha + dalpha_prev / 6) x dnu + (nu + dnu_prev / 6) x dalpha]
 *
 * where alpha and nu are the running sums before the new increment. Savage's velocity form is first
 * order in the rotation, which leaves a rectified error of 1/2 integral phi x (phi x f) dt. Under
 * vibration with a large static force, such as gravity on a hovering vehicle, that is a vertical
 * bias, so each increment also adds 1/2 m x (m x dnu) with m its midpoint rotation. Inputs are body
 * FRD. It does not remove sensor bias, scale factor or misalignment; the estimator does that.
 */
export const imuDeltaModel = Object.freeze({
  version: 'imu-delta-coning-sculling-v1',
  /** Increments per navigation update before the accumulator refuses more. */
  maximumIncrements: 64,
  maximumIncrementS: 0.01,
  maximumIntervalS: 0.05,
  /** Plausibility bounds per increment. */
  maximumDeltaAngleRad: 0.35,
  maximumDeltaVelocityMps: 10,
})

export interface ImuIncrement {
  /** End of the integration interval on the local monotonic clock. */
  atUs: number
  deltaAngleRad: SensorVector
  deltaVelocityMps: SensorVector
}

export interface ImuDelta {
  /** Start and end of the accumulated interval. */
  fromUs: number
  atUs: number
  /** Rotation vector from the start body frame to the end body frame. */
  deltaAngleRad: SensorVector
  /** Specific-force velocity change resolved in the start body frame. */
  deltaVelocityMps: SensorVector
  increments: number
  /** Magnitudes of the corrections applied, for evidence and tests. */
  coningRad: number
  rotationAndScullingMps: number
}

export interface ImuDeltaOptions {
  /** Apply coning and sculling. False sums the increments, for comparison only. */
  compensate?: boolean
}

const plus = (a: SensorVector, b: SensorVector): SensorVector => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const scale = (a: SensorVector, s: number): SensorVector => [a[0] * s, a[1] * s, a[2] * s]
const cross = (a: SensorVector, b: SensorVector): SensorVector => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const bounded = (v: unknown, limit: number): v is SensorVector => Array.isArray(v) && v.length === 3 && v.every(x => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= limit)

export type ImuIncrementResult = { accepted: true } | { accepted: false, reason: 'invalid-increment' | 'time-reversal' | 'increment-gap' | 'interval-full' }

/**
 * Accumulator for one stream. `add` takes each device increment in time order; `take` returns the
 * corrected delta since the previous take and starts a new interval at its end. A rejected increment
 * leaves the accumulator unchanged; a gap requires `restart`, because the missing motion is unknown.
 */
export function createImuDeltaAccumulator(startUs: number, options: ImuDeltaOptions = {}) {
  if (!Number.isSafeInteger(startUs) || startUs < 0) throw new TypeError('Invalid IMU delta start time')
  const compensate = options.compensate ?? true
  let fromUs = startUs, lastUs = startUs, count = 0
  let alpha: SensorVector = [0, 0, 0], beta: SensorVector = [0, 0, 0], nu: SensorVector = [0, 0, 0], scul: SensorVector = [0, 0, 0]
  // The previous increment survives an interval boundary: it is the slope estimate for the next one.
  let previousAngle: SensorVector | null = null, previousVelocity: SensorVector | null = null, previousDt: number | null = null

  function add(increment: ImuIncrement): ImuIncrementResult {
    if (!increment || !Number.isSafeInteger(increment.atUs) || !bounded(increment.deltaAngleRad, imuDeltaModel.maximumDeltaAngleRad)
      || !bounded(increment.deltaVelocityMps, imuDeltaModel.maximumDeltaVelocityMps)) {
      return { accepted: false, reason: 'invalid-increment' }
    }
    const dt = (increment.atUs - lastUs) / 1e6
    if (!(dt > 0)) return { accepted: false, reason: 'time-reversal' }
    if (dt > imuDeltaModel.maximumIncrementS) return { accepted: false, reason: 'increment-gap' }
    if (count >= imuDeltaModel.maximumIncrements || (increment.atUs - fromUs) / 1e6 > imuDeltaModel.maximumIntervalS) return { accepted: false, reason: 'interval-full' }
    const da: SensorVector = [...increment.deltaAngleRad], dv: SensorVector = [...increment.deltaVelocityMps]
    if (compensate) {
      // Without a previous increment the slope term is zero, the first-order form.
      // Weight the slope estimate by dt / previousDt so variable minor intervals remain unbiased.
      const slopeWeight = previousDt !== null ? (dt / previousDt) / 6 : 0
      const a = plus(alpha, scale(previousAngle ?? [0, 0, 0], slopeWeight))
      const n = plus(nu, scale(previousVelocity ?? [0, 0, 0], slopeWeight))
      beta = plus(beta, scale(cross(a, da), 0.5))
      scul = plus(scul, scale(plus(cross(a, dv), cross(n, da)), 0.5))
      // Second-order rotation of this increment's force, 1/2 phi x (phi x dnu) at its midpoint.
      const mid = plus(alpha, scale(da, 0.5))
      scul = plus(scul, scale(cross(mid, cross(mid, dv)), 0.5))
    }
    alpha = plus(alpha, da)
    nu = plus(nu, dv)
    previousAngle = da
    previousVelocity = dv
    previousDt = dt
    lastUs = increment.atUs
    count++
    return { accepted: true }
  }

  function take(): ImuDelta | null {
    if (count === 0) return null
    const rotation = compensate ? plus(scale(cross(alpha, nu), 0.5), scul) : [0, 0, 0] as SensorVector
    const delta: ImuDelta = {
      fromUs,
      atUs: lastUs,
      deltaAngleRad: plus(alpha, beta),
      deltaVelocityMps: plus(nu, rotation),
      increments: count,
      coningRad: Math.hypot(...beta),
      rotationAndScullingMps: Math.hypot(...rotation),
    }
    fromUs = lastUs
    count = 0
    alpha = [0, 0, 0]
    beta = [0, 0, 0]
    nu = [0, 0, 0]
    scul = [0, 0, 0]
    return delta
  }

  /** Discard the partial interval and the slope history after a gap or a fault. */
  function restart(atUs: number) {
    if (!Number.isSafeInteger(atUs) || atUs < lastUs) throw new TypeError('Invalid IMU delta restart time')
    fromUs = atUs
    lastUs = atUs
    count = 0
    alpha = [0, 0, 0]
    beta = [0, 0, 0]
    nu = [0, 0, 0]
    scul = [0, 0, 0]
    previousAngle = null
    previousVelocity = null
    previousDt = null
  }

  return { add, take, restart, pending: () => count }
}
