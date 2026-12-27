import type { SensorVector } from '../sensors/types'
import type { Quaternion } from './frames'
import type { ImuDelta } from './imu-delta'
import { wrapAngleRad } from '../internal/math'
import { multiplyQuaternion, normalizeQuaternion, quaternionEuler, quaternionMatrix, rotateBodyToNed } from './frames'
export { quaternionMatrix } from './frames'

/**
 * Full-covariance error-state inertial EKF for fixture and simulation evidence.
 *
 * Nominal state: LOCAL_NED position and velocity, body FRD to NED quaternion, gyro bias and
 * accelerometer bias. Error state (15): [dp, dv, dtheta, dbg, dba] with a local (body) attitude
 * perturbation, q_true = q * exp(dtheta). Down is positive and gravity is +9.80665 m/s^2 on NED z.
 *
 * Not connected to the physical receive-only path, any controller or any actuator.
 */
export const inertialEkfModel = {
  version: 'inertial-ekf-v1',
  states: 15,
  gravityMps2: 9.80665,
  maximumImuIntervalS: 0.05,
  /** chi-square 99.9% quantiles for the full-innovation gates. */
  gnssGate: 22.458,
  headingGate: 10.828,
  barometerGate: 10.828,
  /** Two-axis optical flow and one-axis range, 99.9% quantiles. */
  opticalFlowGate: 13.816,
  rangeGate: 10.828,
  /** Three-axis visual velocity, 99.9% quantile. */
  visualVelocityGate: 16.266,
  /** A heading source older than this no longer counts as observed heading. */
  headingMaximumAgeUs: 1_000_000,
  /** Reject a magnetometer sample whose field norm or inclination departs from the reference. */
  magneticNormTolerance: 0.15,
  magneticInclinationToleranceRad: 0.17,
  minimumHorizontalFieldGauss: 0.05,
} as const

export interface InertialEkfNoise {
  /** Gyro white-noise density, rad/s/sqrt(Hz). */
  gyroDensity: number
  /** Accelerometer white-noise density, m/s^2/sqrt(Hz). */
  accelDensity: number
  /** Gyro bias random walk, rad/s^2/sqrt(Hz). */
  gyroBiasWalk: number
  /** Accelerometer bias random walk, m/s^3/sqrt(Hz). */
  accelBiasWalk: number
}

export interface InertialEkfInitial {
  atUs: number
  positionM: SensorVector
  velocityMps: SensorVector
  quaternionWxyz: Quaternion
  gyroBiasRadS?: SensorVector
  accelBiasMps2?: SensorVector
  /** One-sigma initial uncertainty per block, applied to all three axes. */
  sigma: { positionM: number, velocityMps: number, attitudeRad: SensorVector, gyroBiasRadS: number, accelBiasMps2: number }
}

export interface InertialImuSample { atUs: number, angularRateRadS: SensorVector, specificForceMps2: SensorVector }
export interface InertialGnssSample {
  positionM: SensorVector
  velocityMps: SensorVector
  positionVariance: SensorVector
  velocityVariance: SensorVector
  /** Antenna phase centre in BODY_FRD metres from the IMU. Omitted means a declared zero lever arm. */
  antennaBodyM?: SensorVector
}
/** Absolute heading from a declared calibrated source; yaw of the ZYX body-to-NED rotation. */
export interface InertialHeadingSample { yawRad: number, variance: number }
/**
 * Calibrated (hard and soft iron corrected) BODY_FRD magnetometer sample with the expected local
 * field in NED, for example from a declared World Magnetic Model evaluation. Declination is the
 * reference field's own east angle.
 */
/**
 * Barometric height fusion with a declared vertical datum. A barometer reports height above a
 * pressure reference, which differs from the ellipsoid or geoid by a weather-dependent offset. That
 * offset is an estimated random-walk state; the datum relation itself is declared, never guessed.
 */
export interface InertialBarometerModel {
  /** Datum the barometric height is referenced to after its offset. */
  datum: 'ellipsoid' | 'geoid'
  /** WGS84 ellipsoid height of the fixed LOCAL_NED origin. */
  originEllipsoidHeightM: number
  /** Geoid height above the ellipsoid at the operating area (N); required for the geoid datum. */
  geoidSeparationM?: number
  offsetSigmaM: number
  /** Offset random walk, m/sqrt(s). */
  offsetWalk: number
  initialOffsetM?: number
}
export interface InertialBarometerSample { heightM: number, variance: number }
/**
 * Downward optical flow sensor with a co-located rangefinder, both looking along BODY_FRD +z, over
 * declared flat ground. Terrain is not estimated: the ground plane is part of the declaration.
 */
export interface InertialOpticalFlowModel {
  /** Sensor position in BODY_FRD metres from the IMU. */
  sensorBodyM: SensorVector
  /** LOCAL_NED down coordinate of the declared flat ground (down is positive). */
  groundDownM: number
  minimumRangeM: number
  maximumRangeM: number
  /** Beyond this tilt the line of sight leaves the declared ground model and samples are refused. */
  maximumTiltRad: number
}
/**
 * Ground line-of-sight angular rate in BODY_FRD x and y, rad/s, as the image measures it at the
 * filter epoch. It includes body rotation: flow = [v_y / range - w_x, -v_x / range - w_y], where v is
 * the sensor velocity in BODY_FRD, w the true body rate and range the distance along body +z.
 */
export interface InertialOpticalFlowSample { flowRadS: [number, number], variance: number }
/** Distance from the sensor to the declared ground along BODY_FRD +z. */
export interface InertialRangeSample { rangeM: number, variance: number }
/** Declared camera mounting: camera-to-body rotation and camera centre in BODY_FRD metres from the IMU. */
export interface InertialCameraExtrinsics { cameraToBodyWxyz: Quaternion, cameraBodyM: SensorVector }
/**
 * Camera-centre velocity in the camera frame, as a visual-inertial odometry front end reports it:
 * v_c = C^T (R^T v + w x l), with C the camera-to-body rotation, R body to NED, l the camera position
 * in BODY_FRD and w the bias-corrected body rate. The sample is taken to be at the filter epoch; use
 * the delayed fusion wrapper for a late one.
 */
export interface InertialVisualVelocitySample { velocityCameraMps: SensorVector, variance: SensorVector, extrinsics: InertialCameraExtrinsics }
export interface InertialMagnetometerSample { fieldBodyGauss: SensorVector, sigmaGauss: number, referenceNedGauss: SensorVector }

export interface InertialEkfState {
  atUs: number
  positionM: SensorVector
  velocityMps: SensorVector
  quaternionWxyz: Quaternion
  gyroBiasRadS: SensorVector
  accelBiasMps2: SensorVector
  /** Row-major 15 x 15 error-state covariance. */
  covariance: number[]
  /** Last measured body rate, for lever-arm velocity. */
  rateRadS: SensorVector
  /** Filter epoch of the last fused heading, or null. */
  headingAtUs: number | null
  consecutiveHeadingRejections: number
  yawResets: number
  /** Estimated pressure-reference offset in metres, or null without a barometer model. */
  barometerOffsetM: number | null
}

export type InertialUpdateResult =
  | { accepted: true, nis: number, dof: number }
  | { accepted: false, reason: 'invalid-input' | 'filter-invalid' | 'innovation-gate' | 'innovation-not-positive-definite' | 'magnetic-disturbance' | 'outside-flow-geometry', nis: number | null, dof: number }

const P = 0, V = 3, TH = 6, BG = 9, BA = 12
/** Optional barometric offset state, appended after the 15 inertial error states. */
const BO = 15

const finite = (v: unknown, limit = 1e6): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < limit
const vec3 = (v: unknown, limit = 1e6): v is SensorVector => Array.isArray(v) && v.length === 3 && v.every(x => finite(x, limit))
const positive3 = (v: unknown): v is SensorVector => vec3(v) && v.every(x => x > 0)
const sub = (a: SensorVector, b: SensorVector): SensorVector => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]

/** Exponential map of a rotation vector to a unit quaternion. */
export function rotationQuaternion(theta: SensorVector): Quaternion {
  const angle = Math.hypot(...theta)
  if (angle < 1e-9) return normalizeQuaternion([1, theta[0] / 2, theta[1] / 2, theta[2] / 2])
  const s = Math.sin(angle / 2) / angle
  return [Math.cos(angle / 2), theta[0] * s, theta[1] * s, theta[2] * s]
}

/** Logarithm map: rotation vector of a unit quaternion, shortest path. */
export function quaternionRotationVector(q: Quaternion): SensorVector {
  const sign = q[0] < 0 ? -1 : 1
  const w = q[0] * sign, v: SensorVector = [q[1] * sign, q[2] * sign, q[3] * sign]
  const s = Math.hypot(...v)
  if (s < 1e-12) return [2 * v[0], 2 * v[1], 2 * v[2]]
  const angle = 2 * Math.atan2(s, w)
  return [v[0] * angle / s, v[1] * angle / s, v[2] * angle / s]
}

/** Local attitude error such that truth = estimate * exp(error). */
export function attitudeError(estimate: Quaternion, truth: Quaternion): SensorVector {
  return quaternionRotationVector(multiplyQuaternion([estimate[0], -estimate[1], -estimate[2], -estimate[3]], truth))
}

function identity(size: number): number[] {
  const out = Array.from({ length: size * size }, () => 0)
  for (let i = 0; i < size; i++) out[i * size + i] = 1
  return out
}

function multiply(a: ArrayLike<number>, b: ArrayLike<number>, rows: number, inner: number, columns: number): number[] {
  const out = new Array<number>(rows * columns).fill(0)
  for (let i = 0; i < rows; i++) {
    for (let k = 0; k < inner; k++) {
      const value = a[i * inner + k]!
      if (value === 0) continue
      for (let j = 0; j < columns; j++) out[i * columns + j]! += value * b[k * columns + j]!
    }
  }
  return out
}

function transpose(a: ArrayLike<number>, rows: number, columns: number): number[] {
  const out = new Array<number>(rows * columns).fill(0)
  for (let i = 0; i < rows; i++) for (let j = 0; j < columns; j++) out[j * rows + i] = a[i * columns + j]!
  return out
}

function symmetrize(a: Float64Array | number[], size: number) {
  for (let i = 0; i < size; i++) {
    for (let j = i + 1; j < size; j++) {
      const mean = (a[i * size + j]! + a[j * size + i]!) / 2
      a[i * size + j] = mean
      a[j * size + i] = mean
    }
  }
}

/** Allocation-free lower Cholesky factor into `out`, returning false when not positive definite. */
function choleskyInto(a: ArrayLike<number>, size: number, out: Float64Array): boolean {
  out.fill(0, 0, size * size)
  for (let i = 0; i < size; i++) {
    const iRow = i * size
    for (let j = 0; j <= i; j++) {
      const jRow = j * size
      let sum = a[iRow + j]!
      for (let k = 0; k < j; k++) sum -= out[iRow + k]! * out[jRow + k]!
      if (i === j) {
        if (!(sum > 0) || !Number.isFinite(sum)) return false
        out[iRow + i] = Math.sqrt(sum)
      }
      else {
        out[iRow + j] = sum / out[jRow + j]!
      }
    }
  }
  return true
}

/** Lower Cholesky factor, or null when the matrix is not numerically positive definite. */
export function cholesky(a: ArrayLike<number>, size: number): number[] | null {
  const out = new Float64Array(size * size)
  return choleskyInto(a, size, out) ? Array.from(out) : null
}

/** Solve A X = B for symmetric positive definite A using its Cholesky factor. B is size x columns. */
function choleskySolve(l: number[], b: number[], size: number, columns: number): number[] {
  const y = [...b]
  for (let c = 0; c < columns; c++) {
    for (let i = 0; i < size; i++) {
      let sum = y[i * columns + c]!
      for (let k = 0; k < i; k++) sum -= l[i * size + k]! * y[k * columns + c]!
      y[i * columns + c] = sum / l[i * size + i]!
    }
    for (let i = size - 1; i >= 0; i--) {
      let sum = y[i * columns + c]!
      for (let k = i + 1; k < size; k++) sum -= l[k * size + i]! * y[k * columns + c]!
      y[i * columns + c] = sum / l[i * size + i]!
    }
  }
  return y
}

/** Quadratic form x^T A^-1 x for a symmetric positive definite A, or null if it is not. */
export function mahalanobis(a: number[], x: number[]): number | null {
  const l = cholesky(a, x.length)
  if (!l) return null
  const solved = choleskySolve(l, x, x.length, 1)
  return x.reduce((sum, value, i) => sum + value * solved[i]!, 0)
}

function skew(v: SensorVector): number[] {
  return [0, -v[2], v[1], v[2], 0, -v[0], -v[1], v[0], 0]
}

function setBlock(target: number[], size: number, row: number, column: number, block: number[], scale = 1) {
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) target[(row + i) * size + column + j] = block[i * 3 + j]! * scale
}

export interface OpticalFlowPrediction {
  valid: boolean
  heightM: number
  rangeM: number
  flowRadS: [number, number]
  /** Rows over the 15 inertial error states: range, then flow x and flow y. */
  rangeJacobian: number[]
  flowJacobian: number[]
}

/**
 * Predicted range and optical flow with analytic Jacobians for the local attitude error
 * (R' = R (I + [dtheta]x)). `rateRadS` is the measured body rate; the gyro bias is removed here.
 */
export function predictOpticalFlow(
  nominal: { positionM: SensorVector, velocityMps: SensorVector, quaternionWxyz: Quaternion, gyroBiasRadS: SensorVector },
  rateRadS: SensorVector,
  model: InertialOpticalFlowModel,
): OpticalFlowPrediction {
  const r = quaternionMatrix(nominal.quaternionWxyz), l = model.sensorBodyM
  const rl = multiply(r, l, 3, 3, 1)
  const height = model.groundDownM - nominal.positionM[2] - rl[2]!
  const c = r[8]!
  const range = c > 1e-6 ? height / c : Number.POSITIVE_INFINITY
  const valid = c >= Math.cos(model.maximumTiltRad) && height > 0 && range >= model.minimumRangeM && range <= model.maximumRangeM
  if (!valid || c <= 1e-6 || !(range > 0) || !Number.isFinite(range)) {
    return {
      valid: false,
      heightM: height,
      rangeM: range,
      flowRadS: [0, 0],
      rangeJacobian: Array.from({ length: 15 }, () => 0),
      flowJacobian: Array.from({ length: 30 }, () => 0),
    }
  }
  const omega = sub(rateRadS, nominal.gyroBiasRadS)
  const rotated = multiply(transpose(r, 3, 3), nominal.velocityMps, 3, 3, 1) as SensorVector
  const swept: SensorVector = [omega[1] * l[2] - omega[2] * l[1], omega[2] * l[0] - omega[0] * l[2], omega[0] * l[1] - omega[1] * l[0]]
  const vb: SensorVector = [rotated[0] + swept[0], rotated[1] + swept[1], rotated[2] + swept[2]]
  const flow: [number, number] = [vb[1] / range - omega[0], -vb[0] / range - omega[1]]
  // dh: -1 on down position; +(R [l]x)_z on attitude. dc on attitude: [-R21, R20, 0].
  const rlx = multiply(r, skew(l), 3, 3, 3)
  const dh = Array.from({ length: 15 }, () => 0)
  dh[P + 2] = -1
  for (let j = 0; j < 3; j++) dh[TH + j] = rlx[6 + j]!
  const dc = [-r[7]!, r[6]!, 0]
  const rangeJacobian = dh.map((value, i) => value / c - (i >= TH && i < TH + 3 ? height * dc[i - TH]! / (c * c) : 0))
  // dvb: R^T on velocity, [vb0]x on attitude (rotation part only), [l]x on gyro bias.
  const dvb = Array.from({ length: 45 }, () => 0)
  const vx = skew(rotated), lx = skew(l)
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    dvb[i * 15 + V + j] = r[j * 3 + i]!
    dvb[i * 15 + TH + j] = vx[i * 3 + j]!
    dvb[i * 15 + BG + j] = lx[i * 3 + j]!
  }
  const flowJacobian = Array.from({ length: 30 }, () => 0)
  for (let k = 0; k < 15; k++) {
    flowJacobian[k] = dvb[15 + k]! / range - vb[1] * rangeJacobian[k]! / (range * range)
    flowJacobian[15 + k] = -dvb[k]! / range + vb[0] * rangeJacobian[k]! / (range * range)
  }
  // The rotational term -w depends on the bias through w = rate - bg.
  flowJacobian[BG] = flowJacobian[BG]! + 1
  flowJacobian[15 + BG + 1] = flowJacobian[15 + BG + 1]! + 1
  return { valid, heightM: height, rangeM: range, flowRadS: flow, rangeJacobian, flowJacobian }
}

/** Predicted camera-frame velocity and its 3 x 15 Jacobian over the error state. */
export function predictVisualVelocity(
  nominal: { velocityMps: SensorVector, quaternionWxyz: Quaternion, gyroBiasRadS: SensorVector },
  rateRadS: SensorVector,
  extrinsics: InertialCameraExtrinsics,
): { velocityCameraMps: SensorVector, jacobian: number[] } {
  const r = quaternionMatrix(nominal.quaternionWxyz), ct = transpose(quaternionMatrix(extrinsics.cameraToBodyWxyz), 3, 3), l = extrinsics.cameraBodyM
  const omega = sub(rateRadS, nominal.gyroBiasRadS)
  const rotated = multiply(transpose(r, 3, 3), nominal.velocityMps, 3, 3, 1) as SensorVector
  const swept: SensorVector = [omega[1] * l[2] - omega[2] * l[1], omega[2] * l[0] - omega[0] * l[2], omega[0] * l[1] - omega[1] * l[0]]
  const body = [rotated[0] + swept[0], rotated[1] + swept[1], rotated[2] + swept[2]]
  // Body velocity rows: R^T on velocity, [R^T v]x on the local attitude error, [l]x on gyro bias.
  const dvb = Array.from({ length: 45 }, () => 0)
  const vx = skew(rotated), lx = skew(l)
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    dvb[i * 15 + V + j] = r[j * 3 + i]!
    dvb[i * 15 + TH + j] = vx[i * 3 + j]!
    dvb[i * 15 + BG + j] = lx[i * 3 + j]!
  }
  return { velocityCameraMps: multiply(ct, body, 3, 3, 1) as SensorVector, jacobian: multiply(ct, dvb, 3, 3, 15) }
}

function validNoise(noise: InertialEkfNoise): boolean {
  return !!noise && [noise.gyroDensity, noise.accelDensity, noise.gyroBiasWalk, noise.accelBiasWalk].every(v => finite(v, 1e3) && v >= 0)
}

export function createInertialEkf(noise: InertialEkfNoise, initial: InertialEkfInitial, options: { barometer?: InertialBarometerModel, opticalFlow?: InertialOpticalFlowModel } = {}) {
  if (!validNoise(noise)) throw new TypeError('Invalid inertial EKF noise model')
  const baro = options.barometer ? { ...options.barometer } : null
  if (baro && (!['ellipsoid', 'geoid'].includes(baro.datum) || !finite(baro.originEllipsoidHeightM, 100000)
    || (baro.datum === 'geoid' ? !finite(baro.geoidSeparationM, 200) : baro.geoidSeparationM !== undefined)
    || !finite(baro.offsetSigmaM, 1e4) || baro.offsetSigmaM <= 0 || !finite(baro.offsetWalk, 100) || baro.offsetWalk < 0
    || (baro.initialOffsetM !== undefined && !finite(baro.initialOffsetM, 1e4)))) {
    throw new TypeError('Invalid inertial EKF barometer model')
  }
  const flowModel = options.opticalFlow ? { ...options.opticalFlow, sensorBodyM: [...options.opticalFlow.sensorBodyM] as SensorVector } : null
  if (flowModel && (!vec3(flowModel.sensorBodyM, 10) || !finite(flowModel.groundDownM, 1e5) || !finite(flowModel.minimumRangeM, 1e3) || flowModel.minimumRangeM <= 0
    || !finite(flowModel.maximumRangeM, 1e3) || flowModel.maximumRangeM <= flowModel.minimumRangeM || !finite(flowModel.maximumTiltRad, 2) || flowModel.maximumTiltRad <= 0 || flowModel.maximumTiltRad >= Math.PI / 2)) {
    throw new TypeError('Invalid inertial EKF optical flow model')
  }
  const n = baro ? BO + 1 : inertialEkfModel.states
  const s = initial?.sigma
  if (!initial || !Number.isSafeInteger(initial.atUs) || initial.atUs < 0 || !vec3(initial.positionM) || !vec3(initial.velocityMps, 1e3)
    || !Array.isArray(initial.quaternionWxyz) || initial.quaternionWxyz.length !== 4 || !initial.quaternionWxyz.every(x => finite(x, 2))
    || (initial.gyroBiasRadS !== undefined && !vec3(initial.gyroBiasRadS, 1)) || (initial.accelBiasMps2 !== undefined && !vec3(initial.accelBiasMps2, 10))
    || !s || !finite(s.positionM) || s.positionM <= 0 || !finite(s.velocityMps) || s.velocityMps <= 0 || !positive3(s.attitudeRad)
    || !finite(s.gyroBiasRadS) || s.gyroBiasRadS <= 0 || !finite(s.accelBiasMps2) || s.accelBiasMps2 <= 0) {
    throw new TypeError('Invalid inertial EKF initial state')
  }
  let atUs = initial.atUs
  let p: SensorVector = [...initial.positionM], v: SensorVector = [...initial.velocityMps]
  let q = normalizeQuaternion([...initial.quaternionWxyz] as Quaternion)
  let bg: SensorVector = initial.gyroBiasRadS ? [...initial.gyroBiasRadS] : [0, 0, 0]
  let ba: SensorVector = initial.accelBiasMps2 ? [...initial.accelBiasMps2] : [0, 0, 0]
  const cov = new Float64Array(n * n)
  const fpScratch = new Float64Array(n * n)
  const covScratch = new Float64Array(n * n)
  const ikhScratch = new Float64Array(n * n)
  const cholScratch = new Float64Array(n * n)
  const maxFastM = 6
  const phtScratch = new Float64Array(n * maxFastM)
  const gainScratch = new Float64Array(n * maxFastM)
  const grScratch = new Float64Array(n * maxFastM)
  const sScratch = new Float64Array(maxFastM * maxFastM)
  const solvedScratch = new Float64Array(maxFastM)
  const gnssHScratch = new Float64Array(6 * n)
  const gnssNoiseScratch = new Float64Array(36)
  const dxScratch = new Float64Array(n)
  const diagonal = [s.positionM, s.positionM, s.positionM, s.velocityMps, s.velocityMps, s.velocityMps, ...s.attitudeRad, s.gyroBiasRadS, s.gyroBiasRadS, s.gyroBiasRadS, s.accelBiasMps2, s.accelBiasMps2, s.accelBiasMps2]
  if (baro) diagonal.push(baro.offsetSigmaM)
  diagonal.forEach((sigma, i) => { cov[i * n + i] = sigma * sigma })
  let offset = baro?.initialOffsetM ?? 0
  const barometer = { accepted: 0, consecutiveRejections: 0, steps: 0, resets: 0 }
  const opticalFlow = { flowAccepted: 0, rangeAccepted: 0, outsideGeometry: 0, consecutiveRejections: 0 }
  let fault: string | null = null
  let predictions = 0
  let rate: SensorVector = [0, 0, 0], headingAtUs: number | null = null, headingRejections = 0, yawResets = 0
  const updates = { gnss: 0, heading: 0, rejected: 0 }

  function fail(reason: string) {
    fault ??= reason
  }

  /** Inject the error state, then apply the reset Jacobian to keep covariance in the new tangent space. */
  function inject(dx: ArrayLike<number>) {
    for (let i = 0; i < 3; i++) {
      p[i]! += dx[P + i]!
      v[i]! += dx[V + i]!
      bg[i]! += dx[BG + i]!
      ba[i]! += dx[BA + i]!
    }
    if (baro) offset += dx[BO]!
    const dtheta: SensorVector = [dx[TH]!, dx[TH + 1]!, dx[TH + 2]!]
    q = normalizeQuaternion(multiplyQuaternion(q, rotationQuaternion(dtheta)))
    // G = I except for the 3x3 block G_th = I - 0.5 * [dtheta]_x at (TH..TH+2, TH..TH+2).
    const hx = 0.5 * dtheta[0], hy = 0.5 * dtheta[1], hz = 0.5 * dtheta[2]
    const g00 = 1, g01 = hz, g02 = -hy
    const g10 = -hz, g11 = 1, g12 = hx
    const g20 = hy, g21 = -hx, g22 = 1
    // Left-multiply rows TH..TH+2 by G_th: P[TH..TH+2, j] = G_th * P[TH..TH+2, j]
    const r0 = TH * n, r1 = (TH + 1) * n, r2 = (TH + 2) * n
    for (let j = 0; j < n; j++) {
      const a0 = cov[r0 + j]!, a1 = cov[r1 + j]!, a2 = cov[r2 + j]!
      cov[r0 + j] = g00 * a0 + g01 * a1 + g02 * a2
      cov[r1 + j] = g10 * a0 + g11 * a1 + g12 * a2
      cov[r2 + j] = g20 * a0 + g21 * a1 + g22 * a2
    }
    // Right-multiply cols TH..TH+2 by G_th^T: P[i, TH..TH+2] = P[i, TH..TH+2] * G_th^T
    for (let i = 0; i < n; i++) {
      const row = i * n
      const a0 = cov[row + TH]!, a1 = cov[row + TH + 1]!, a2 = cov[row + TH + 2]!
      cov[row + TH] = a0 * g00 + a1 * g01 + a2 * g02
      cov[row + TH + 1] = a0 * g10 + a1 * g11 + a2 * g12
      cov[row + TH + 2] = a0 * g20 + a1 * g21 + a2 * g22
    }
    symmetrize(cov, n)
    if (!vec3(p) || !vec3(v, 1e3) || !vec3(bg, 1) || !vec3(ba, 10) || (baro && !finite(offset, 1e4))) fail('state-out-of-bounds')
  }

  function correct(h: ArrayLike<number>, residual: number[], r: ArrayLike<number>, gate: number, apply = true, count = true): InertialUpdateResult {
    const m = residual.length
    if (fault) return { accepted: false, reason: 'filter-invalid', nis: null, dof: m }
    const pht = m <= maxFastM ? phtScratch : new Float64Array(n * m)
    for (let i = 0; i < n; i++) {
      const ci = i * n
      for (let j = 0; j < m; j++) {
        const hj = j * n
        let sum = 0
        for (let k = 0; k < n; k++) sum += cov[ci + k]! * h[hj + k]!
        pht[i * m + j] = sum
      }
    }
    const innovation = m <= maxFastM ? sScratch.subarray(0, m * m) : new Float64Array(m * m)
    for (let i = 0; i < m; i++) {
      const hi = i * n
      for (let j = 0; j < m; j++) {
        let sum = r[i * m + j]!
        for (let k = 0; k < n; k++) sum += h[hi + k]! * pht[k * m + j]!
        innovation[i * m + j] = sum
      }
    }
    symmetrize(innovation, m)
    const l = m <= n ? cholScratch.subarray(0, m * m) : new Float64Array(m * m)
    if (!choleskyInto(innovation, m, l)) { if (apply && count) updates.rejected++; return { accepted: false, reason: 'innovation-not-positive-definite', nis: null, dof: m } }
    const solved = m <= maxFastM ? solvedScratch : new Float64Array(m)
    for (let i = 0; i < m; i++) {
      let sum = residual[i]!
      for (let k = 0; k < i; k++) sum -= l[i * m + k]! * solved[k]!
      solved[i] = sum / l[i * m + i]!
    }
    for (let i = m - 1; i >= 0; i--) {
      let sum = solved[i]!
      for (let k = i + 1; k < m; k++) sum -= l[k * m + i]! * solved[k]!
      solved[i] = sum / l[i * m + i]!
    }
    let nis = 0
    for (let i = 0; i < m; i++) nis += residual[i]! * solved[i]!
    if (!(nis <= gate)) { if (apply && count) updates.rejected++; return { accepted: false, reason: 'innovation-gate', nis, dof: m } }
    if (!apply) return { accepted: true, nis, dof: m }
    // K = P H^T S^-1, solved row-wise via S * K[col, :]^T = PHT[col, :]^T.
    const gain = m <= maxFastM ? gainScratch : new Float64Array(n * m)
    for (let col = 0; col < n; col++) {
      const base = col * m
      for (let i = 0; i < m; i++) {
        let sum = pht[base + i]!
        for (let k = 0; k < i; k++) sum -= l[i * m + k]! * gain[base + k]!
        gain[base + i] = sum / l[i * m + i]!
      }
      for (let i = m - 1; i >= 0; i--) {
        let sum = gain[base + i]!
        for (let k = i + 1; k < m; k++) sum -= l[k * m + i]! * gain[base + k]!
        gain[base + i] = sum / l[i * m + i]!
      }
    }
    for (let i = 0; i < n; i++) {
      const base = i * m
      let sum = 0
      for (let k = 0; k < m; k++) sum += gain[base + k]! * residual[k]!
      dxScratch[i] = sum
    }
    // Joseph form keeps the covariance symmetric and positive semidefinite under rounding.
    for (let i = 0; i < n; i++) {
      const gi = i * m, row = i * n
      for (let j = 0; j < n; j++) {
        let sum = 0
        for (let k = 0; k < m; k++) sum += gain[gi + k]! * h[k * n + j]!
        ikhScratch[row + j] = (i === j ? 1 : 0) - sum
      }
    }
    fpScratch.fill(0)
    for (let i = 0; i < n; i++) {
      const iRow = i * n
      for (let k = 0; k < n; k++) {
        const value = ikhScratch[iRow + k]!
        if (value === 0) continue
        const kRow = k * n
        for (let j = 0; j < n; j++) fpScratch[iRow + j]! += value * cov[kRow + j]!
      }
    }
    for (let i = 0; i < n; i++) {
      const iRow = i * n
      for (let j = 0; j < n; j++) {
        const jRow = j * n
        let sum = 0
        for (let k = 0; k < n; k++) sum += fpScratch[iRow + k]! * ikhScratch[jRow + k]!
        covScratch[iRow + j] = sum
      }
    }
    const gr = m <= maxFastM ? grScratch : new Float64Array(n * m)
    for (let i = 0; i < n; i++) {
      const gi = i * m
      for (let j = 0; j < m; j++) {
        let sum = 0
        for (let k = 0; k < m; k++) sum += gain[gi + k]! * r[k * m + j]!
        gr[gi + j] = sum
      }
    }
    for (let i = 0; i < n; i++) {
      const iRow = i * n, gi = i * m
      for (let j = 0; j < n; j++) {
        const gj = j * m
        let sum = 0
        for (let k = 0; k < m; k++) sum += gr[gi + k]! * gain[gj + k]!
        covScratch[iRow + j]! += sum
      }
    }
    cov.set(covScratch)
    symmetrize(cov, n)
    inject(dxScratch)
    if (!choleskyInto(cov, n, cholScratch)) fail('covariance-not-positive-definite')
    return fault ? { accepted: false, reason: 'filter-invalid', nis, dof: m } : { accepted: true, nis, dof: m }
  }

  function predict(sample: InertialImuSample, options?: { replay?: boolean }): { accepted: boolean, reason?: string } {
    if (fault) return { accepted: false, reason: 'filter-invalid' }
    if (!sample || !Number.isSafeInteger(sample.atUs) || !vec3(sample.angularRateRadS, 35) || !vec3(sample.specificForceMps2, 1e3)) {
      fail('invalid-imu')
      return { accepted: false, reason: 'invalid-imu' }
    }
    const dt = (sample.atUs - atUs) / 1e6
    if (!(dt > 0) || dt > inertialEkfModel.maximumImuIntervalS) {
      fail(dt <= 0 ? 'imu-time-reversal' : 'imu-gap')
      return { accepted: false, reason: fault! }
    }
    const omega = sub(sample.angularRateRadS, bg), force = sub(sample.specificForceMps2, ba)
    propagate(dt, [omega[0] * dt, omega[1] * dt, omega[2] * dt], force)
    atUs = sample.atUs
    rate = [...sample.angularRateRadS]
    if (!options?.replay) predictions++
    return fault ? { accepted: false, reason: fault } : { accepted: true }
  }

  /**
   * Propagate with an accumulated delta from `createImuDeltaAccumulator`. The delta must start at the
   * current filter time, so no motion between updates is skipped. Its delta velocity is resolved in
   * the start body frame with rotation and sculling compensation, so the start attitude applies.
   */
  function predictDelta(delta: ImuDelta): { accepted: boolean, reason?: string } {
    if (fault) return { accepted: false, reason: 'filter-invalid' }
    if (!delta || !Number.isSafeInteger(delta.atUs) || !Number.isSafeInteger(delta.fromUs) || !vec3(delta.deltaAngleRad, 2) || !vec3(delta.deltaVelocityMps, 50)) {
      fail('invalid-imu')
      return { accepted: false, reason: 'invalid-imu' }
    }
    if (delta.fromUs !== atUs) {
      fail('imu-delta-discontinuity')
      return { accepted: false, reason: fault! }
    }
    const dt = (delta.atUs - atUs) / 1e6
    if (!(dt > 0) || dt > inertialEkfModel.maximumImuIntervalS) {
      fail(dt <= 0 ? 'imu-time-reversal' : 'imu-gap')
      return { accepted: false, reason: fault! }
    }
    const impliedRate: SensorVector = [delta.deltaAngleRad[0] / dt, delta.deltaAngleRad[1] / dt, delta.deltaAngleRad[2] / dt]
    const impliedForce: SensorVector = [delta.deltaVelocityMps[0] / dt, delta.deltaVelocityMps[1] / dt, delta.deltaVelocityMps[2] / dt]
    if (!vec3(impliedRate, 35) || !vec3(impliedForce, 1e3)) {
      fail('invalid-imu')
      return { accepted: false, reason: 'invalid-imu' }
    }
    const angle = sub(delta.deltaAngleRad, [bg[0] * dt, bg[1] * dt, bg[2] * dt])
    const force = sub(impliedForce, ba)
    propagate(dt, angle, force)
    atUs = delta.atUs
    rate = impliedRate
    predictions++
    return fault ? { accepted: false, reason: fault } : { accepted: true }
  }

  /** Mean bias-corrected specific force and the bias-corrected rotation vector over dt. */
  function propagate(dt: number, angle: SensorVector, force: SensorVector) {
    const [qw, qx, qy, qz] = q
    const r00 = 1 - 2 * (qy * qy + qz * qz), r01 = 2 * (qx * qy - qw * qz), r02 = 2 * (qx * qz + qw * qy)
    const r10 = 2 * (qx * qy + qw * qz), r11 = 1 - 2 * (qx * qx + qz * qz), r12 = 2 * (qy * qz - qw * qx)
    const r20 = 2 * (qx * qz - qw * qy), r21 = 2 * (qy * qz + qw * qx), r22 = 1 - 2 * (qx * qx + qy * qy)
    const fx = force[0], fy = force[1], fz = force[2]
    const ax = r00 * fx + r01 * fy + r02 * fz
    const ay = r10 * fx + r11 * fy + r12 * fz
    const az = r20 * fx + r21 * fy + r22 * fz + inertialEkfModel.gravityMps2
    const halfDt2 = 0.5 * dt * dt
    p[0] += v[0] * dt + halfDt2 * ax
    p[1] += v[1] * dt + halfDt2 * ay
    p[2] += v[2] * dt + halfDt2 * az
    v[0] += ax * dt
    v[1] += ay * dt
    v[2] += az * dt
    const deltaQ = rotationQuaternion(angle)
    q = normalizeQuaternion(multiplyQuaternion(q, deltaQ))
    // Discrete error-state transition (Sola 2017, eq. 269), local attitude error.
    // Exploit the exact block sparsity of F to compute F * P * F^T without allocating n x n matrices.
    // F_v_th = -dt * R * [force]_x
    const fvth00 = -dt * (r01 * fz - r02 * fy), fvth01 = -dt * (r02 * fx - r00 * fz), fvth02 = -dt * (r00 * fy - r01 * fx)
    const fvth10 = -dt * (r11 * fz - r12 * fy), fvth11 = -dt * (r12 * fx - r10 * fz), fvth12 = -dt * (r10 * fy - r11 * fx)
    const fvth20 = -dt * (r21 * fz - r22 * fy), fvth21 = -dt * (r22 * fx - r20 * fz), fvth22 = -dt * (r20 * fy - r21 * fx)
    // F_v_ba = -dt * R
    const fvba00 = -dt * r00, fvba01 = -dt * r01, fvba02 = -dt * r02
    const fvba10 = -dt * r10, fvba11 = -dt * r11, fvba12 = -dt * r12
    const fvba20 = -dt * r20, fvba21 = -dt * r21, fvba22 = -dt * r22
    // F_th_th = R(deltaQ)^T
    const [dw, dx, dy, dz] = deltaQ
    const ft00 = 1 - 2 * (dy * dy + dz * dz), ft01 = 2 * (dx * dy + dw * dz), ft02 = 2 * (dx * dz - dw * dy)
    const ft10 = 2 * (dx * dy - dw * dz), ft11 = 1 - 2 * (dx * dx + dz * dz), ft12 = 2 * (dy * dz + dw * dx)
    const ft20 = 2 * (dx * dz + dw * dy), ft21 = 2 * (dy * dz - dw * dx), ft22 = 1 - 2 * (dx * dx + dy * dy)

    // Step 1: fpScratch = F * cov
    for (let j = 0; j < n; j++) {
      // P rows: P + dt * V
      fpScratch[0 * n + j] = cov[0 * n + j]! + dt * cov[3 * n + j]!
      fpScratch[1 * n + j] = cov[1 * n + j]! + dt * cov[4 * n + j]!
      fpScratch[2 * n + j] = cov[2 * n + j]! + dt * cov[5 * n + j]!
      // V rows: V + F_v_th * TH + F_v_ba * BA
      const t0 = cov[6 * n + j]!, t1 = cov[7 * n + j]!, t2 = cov[8 * n + j]!
      const a0 = cov[12 * n + j]!, a1 = cov[13 * n + j]!, a2 = cov[14 * n + j]!
      fpScratch[3 * n + j] = cov[3 * n + j]! + fvth00 * t0 + fvth01 * t1 + fvth02 * t2 + fvba00 * a0 + fvba01 * a1 + fvba02 * a2
      fpScratch[4 * n + j] = cov[4 * n + j]! + fvth10 * t0 + fvth11 * t1 + fvth12 * t2 + fvba10 * a0 + fvba11 * a1 + fvba12 * a2
      fpScratch[5 * n + j] = cov[5 * n + j]! + fvth20 * t0 + fvth21 * t1 + fvth22 * t2 + fvba20 * a0 + fvba21 * a1 + fvba22 * a2
      // TH rows: F_th_th * TH - dt * BG
      fpScratch[6 * n + j] = ft00 * t0 + ft01 * t1 + ft02 * t2 - dt * cov[9 * n + j]!
      fpScratch[7 * n + j] = ft10 * t0 + ft11 * t1 + ft12 * t2 - dt * cov[10 * n + j]!
      fpScratch[8 * n + j] = ft20 * t0 + ft21 * t1 + ft22 * t2 - dt * cov[11 * n + j]!
      // BG, BA, and optional BO rows are identity
      for (let i = BG; i < n; i++) fpScratch[i * n + j] = cov[i * n + j]!
    }
    // Step 2: covScratch = fpScratch * F^T
    for (let i = 0; i < n; i++) {
      const row = i * n
      // P cols
      covScratch[row + 0] = fpScratch[row + 0]! + dt * fpScratch[row + 3]!
      covScratch[row + 1] = fpScratch[row + 1]! + dt * fpScratch[row + 4]!
      covScratch[row + 2] = fpScratch[row + 2]! + dt * fpScratch[row + 5]!
      // V cols
      const t0 = fpScratch[row + 6]!, t1 = fpScratch[row + 7]!, t2 = fpScratch[row + 8]!
      const a0 = fpScratch[row + 12]!, a1 = fpScratch[row + 13]!, a2 = fpScratch[row + 14]!
      covScratch[row + 3] = fpScratch[row + 3]! + fvth00 * t0 + fvth01 * t1 + fvth02 * t2 + fvba00 * a0 + fvba01 * a1 + fvba02 * a2
      covScratch[row + 4] = fpScratch[row + 4]! + fvth10 * t0 + fvth11 * t1 + fvth12 * t2 + fvba10 * a0 + fvba11 * a1 + fvba12 * a2
      covScratch[row + 5] = fpScratch[row + 5]! + fvth20 * t0 + fvth21 * t1 + fvth22 * t2 + fvba20 * a0 + fvba21 * a1 + fvba22 * a2
      // TH cols
      covScratch[row + 6] = ft00 * t0 + ft01 * t1 + ft02 * t2 - dt * fpScratch[row + 9]!
      covScratch[row + 7] = ft10 * t0 + ft11 * t1 + ft12 * t2 - dt * fpScratch[row + 10]!
      covScratch[row + 8] = ft20 * t0 + ft21 * t1 + ft22 * t2 - dt * fpScratch[row + 11]!
      // BG, BA, and optional BO cols are identity
      for (let j = BG; j < n; j++) covScratch[row + j] = fpScratch[row + j]!
    }
    cov.set(covScratch)
    const qv = noise.accelDensity ** 2 * dt, qt = noise.gyroDensity ** 2 * dt
    const qbg = noise.gyroBiasWalk ** 2 * dt, qba = noise.accelBiasWalk ** 2 * dt
    for (let i = 0; i < 3; i++) {
      cov[(V + i) * n + V + i]! += qv
      cov[(TH + i) * n + TH + i]! += qt
      cov[(BG + i) * n + BG + i]! += qbg
      cov[(BA + i) * n + BA + i]! += qba
    }
    if (baro) cov[BO * n + BO]! += baro.offsetWalk ** 2 * dt
    symmetrize(cov, n)
    if (!vec3(p) || !vec3(v, 1e3)) fail('state-out-of-bounds')
    if (!cov.every(Number.isFinite)) fail('covariance-not-finite')
  }

  /** Antenna position and velocity at the current filter epoch, including the declared lever arm. */
  function correctGnss(sample: InertialGnssSample, options?: { replay?: boolean }): InertialUpdateResult {
    return gnssUpdate(sample, true, !options?.replay)
  }

  /**
   * The GNSS innovation test against the current prior without fusing, counting or changing state.
   * Fault isolation compares receivers with it before deciding which to fuse.
   */
  function testGnss(sample: InertialGnssSample): InertialUpdateResult {
    return gnssUpdate(sample, false, false)
  }

  function gnssUpdate(sample: InertialGnssSample, apply: boolean, count: boolean): InertialUpdateResult {
    if (fault) return { accepted: false, reason: 'filter-invalid', nis: null, dof: 6 }
    if (!sample || !vec3(sample.positionM) || !vec3(sample.velocityMps, 1e3) || !positive3(sample.positionVariance) || !positive3(sample.velocityVariance)
      || (sample.antennaBodyM !== undefined && !vec3(sample.antennaBodyM, 10))) {
      if (apply && count) updates.rejected++
      return { accepted: false, reason: 'invalid-input', nis: null, dof: 6 }
    }
    const lever: SensorVector = sample.antennaBodyM ? [...sample.antennaBodyM] : [0, 0, 0]
    const r = quaternionMatrix(q)
    const omega = sub(rate, bg)
    const swept: SensorVector = [omega[1] * lever[2] - omega[2] * lever[1], omega[2] * lever[0] - omega[0] * lever[2], omega[0] * lever[1] - omega[1] * lever[0]]
    gnssHScratch.fill(0)
    for (let i = 0; i < 6; i++) gnssHScratch[i * n + i] = 1
    // p_ant = p + R l and v_ant = v + R (w x l); the local attitude error enters through R (I + [dtheta]x).
    const rSkewLever = multiply(r, skew(lever), 3, 3, 3)
    const rSkewSwept = multiply(r, skew(swept), 3, 3, 3)
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        const rl = rSkewLever[i * 3 + j]!
        gnssHScratch[i * n + TH + j] = -rl
        gnssHScratch[(3 + i) * n + TH + j] = -rSkewSwept[i * 3 + j]!
        gnssHScratch[(3 + i) * n + BG + j] = rl
      }
    }
    const antennaPosition = rotateBodyToNed(q, lever), antennaVelocity = rotateBodyToNed(q, swept)
    const residual = [
      ...sub(sample.positionM, [p[0] + antennaPosition[0], p[1] + antennaPosition[1], p[2] + antennaPosition[2]]),
      ...sub(sample.velocityMps, [v[0] + antennaVelocity[0], v[1] + antennaVelocity[1], v[2] + antennaVelocity[2]]),
    ]
    gnssNoiseScratch.fill(0)
    gnssNoiseScratch[0] = sample.positionVariance[0]
    gnssNoiseScratch[7] = sample.positionVariance[1]
    gnssNoiseScratch[14] = sample.positionVariance[2]
    gnssNoiseScratch[21] = sample.velocityVariance[0]
    gnssNoiseScratch[28] = sample.velocityVariance[1]
    gnssNoiseScratch[35] = sample.velocityVariance[2]
    const result = correct(gnssHScratch, residual, gnssNoiseScratch, inertialEkfModel.gnssGate, apply, count)
    if (apply && count && result.accepted) updates.gnss++
    return result
  }

  /** Absolute yaw from a declared calibrated source. Without it yaw stays as observable as motion allows. */
  function correctHeading(sample: InertialHeadingSample, options?: { replay?: boolean }): InertialUpdateResult {
    if (fault) return { accepted: false, reason: 'filter-invalid', nis: null, dof: 1 }
    const count = !options?.replay
    if (!sample || !finite(sample.yawRad, 10) || !finite(sample.variance, 1e4) || sample.variance <= 0) {
      if (count) updates.rejected++
      return { accepted: false, reason: 'invalid-input', nis: null, dof: 1 }
    }
    const r = quaternionMatrix(q)
    const r00 = r[0]!, r10 = r[3]!, d = r00 * r00 + r10 * r10
    if (d < 1e-6) {
      if (count) updates.rejected++
      return { accepted: false, reason: 'invalid-input', nis: null, dof: 1 }
    }
    // yaw = atan2(R10, R00); for R' = R (I + [dtheta]x): dR10 = R11 dz - R12 dy, dR00 = R01 dz - R02 dy.
    const h = Array.from({ length: n }, () => 0)
    h[TH + 1] = (-r00 * r[5]! + r10 * r[2]!) / d
    h[TH + 2] = (r00 * r[4]! - r10 * r[1]!) / d
    const yaw = Math.atan2(r10, r00)
    const residual = wrapAngleRad(sample.yawRad - yaw)
    const result = correct(h, [residual], [sample.variance], inertialEkfModel.headingGate, true, count)
    if (result.accepted) { if (count) updates.heading++; headingAtUs = atUs; headingRejections = 0 }
    else if (count && result.reason === 'innovation-gate') headingRejections++
    return result
  }

  /** Tilt-compensated magnetic heading. Only yaw is corrected, so a disturbed field cannot tilt the estimate. */
  function correctMagnetometer(sample: InertialMagnetometerSample): InertialUpdateResult {
    if (fault) return { accepted: false, reason: 'filter-invalid', nis: null, dof: 1 }
    if (!sample || !vec3(sample.fieldBodyGauss, 100) || !vec3(sample.referenceNedGauss, 100) || !finite(sample.sigmaGauss, 100) || sample.sigmaGauss <= 0) {
      updates.rejected++
      return { accepted: false, reason: 'invalid-input', nis: null, dof: 1 }
    }
    const reference = sample.referenceNedGauss, horizontal = Math.hypot(reference[0], reference[1])
    if (horizontal < inertialEkfModel.minimumHorizontalFieldGauss) {
      updates.rejected++
      return { accepted: false, reason: 'invalid-input', nis: null, dof: 1 }
    }
    const measured = rotateBodyToNed(q, sample.fieldBodyGauss)
    const measuredHorizontal = Math.hypot(measured[0], measured[1])
    const norm = Math.hypot(...measured), expected = Math.hypot(...reference)
    const inclination = Math.atan2(measured[2], measuredHorizontal)
    const expectedInclination = Math.atan2(reference[2], horizontal)
    if (measuredHorizontal < inertialEkfModel.minimumHorizontalFieldGauss
      || Math.abs(norm - expected) > inertialEkfModel.magneticNormTolerance * expected
      || Math.abs(inclination - expectedInclination) > inertialEkfModel.magneticInclinationToleranceRad) {
      updates.rejected++
      return { accepted: false, reason: 'magnetic-disturbance', nis: null, dof: 1 }
    }
    // Remove the estimated yaw to obtain the level-frame field, then compare with the declination.
    const yaw = quaternionEuler(q)[2]
    const levelX = Math.cos(yaw) * measured[0] + Math.sin(yaw) * measured[1]
    const levelY = -Math.sin(yaw) * measured[0] + Math.cos(yaw) * measured[1]
    const declination = Math.atan2(reference[1], reference[0])
    const yawRad = declination - Math.atan2(levelY, levelX)
    // Project local attitude covariance into NED horizontal tilt axes for inclination coupling.
    const r = quaternionMatrix(q)
    let nedTilt0 = 0, nedTilt1 = 0
    for (let a = 0; a < 3; a++) {
      for (let b = 0; b < 3; b++) {
        const pAb = cov[(TH + a) * n + TH + b]!
        nedTilt0 += r[a]! * pAb * r[b]!
        nedTilt1 += r[3 + a]! * pAb * r[3 + b]!
      }
    }
    const tiltVariance = Math.max(0, nedTilt0, nedTilt1)
    const variance = (sample.sigmaGauss / horizontal) ** 2 + Math.tan(expectedInclination) ** 2 * tiltVariance
    if (!Number.isFinite(variance) || variance <= 0 || variance > 1e4) {
      updates.rejected++
      return { accepted: false, reason: 'magnetic-disturbance', nis: null, dof: 1 }
    }
    return correctHeading({ yawRad: wrapAngleRad(yawRad), variance })
  }

  /**
   * Explicit yaw reset to a declared heading, e.g. after consistent heading rejections. Rotates the
   * estimate about NED down, keeps tilt, replaces yaw variance and drops yaw cross-covariance.
   */
  function resetYaw(sample: InertialHeadingSample) {
    if (fault) return { accepted: false as const, reason: 'filter-invalid' as const }
    if (!sample || !finite(sample.yawRad, 10) || !finite(sample.variance, 10) || sample.variance <= 0) return { accepted: false as const, reason: 'invalid-input' as const }
    const before = quaternionEuler(q)[2]
    const delta = wrapAngleRad(sample.yawRad - before)
    const oldR = quaternionMatrix(q)
    const nextQ = normalizeQuaternion(multiplyQuaternion([Math.cos(delta / 2), 0, 0, Math.sin(delta / 2)], q))
    const newR = quaternionMatrix(nextQ)
    const rz = [Math.cos(delta), -Math.sin(delta), 0, Math.sin(delta), Math.cos(delta), 0, 0, 0, 1]
    // Local to global attitude error with the old rotation, rotate with the estimate, then back.
    const toGlobal = identity(n), fromGlobal = identity(n)
    setBlock(toGlobal, n, TH, TH, multiply(rz, oldR, 3, 3, 3))
    setBlock(fromGlobal, n, TH, TH, transpose(newR, 3, 3))
    let global = multiply(multiply(toGlobal, cov, n, n, n), transpose(toGlobal, n, n), n, n, n)
    const yawIndex = TH + 2
    for (let i = 0; i < n; i++) { global[yawIndex * n + i] = 0; global[i * n + yawIndex] = 0 }
    global[yawIndex * n + yawIndex] = sample.variance
    global = multiply(multiply(fromGlobal, global, n, n, n), transpose(fromGlobal, n, n), n, n, n)
    symmetrize(global, n)
    if (!choleskyInto(global, n, cholScratch)) { fail('covariance-not-positive-definite'); return { accepted: false as const, reason: 'filter-invalid' as const } }
    q = nextQ
    cov.set(global)
    yawResets++
    headingRejections = 0
    headingAtUs = atUs
    return { accepted: true as const, previousYawRad: before, deltaRad: delta }
  }

  /** Height above the declared datum predicted for the current state, before the pressure offset. */
  function datumHeight() {
    return baro!.originEllipsoidHeightM - p[2] - (baro!.datum === 'geoid' ? baro!.geoidSeparationM! : 0)
  }

  /** Barometric height = datum height + offset. Down is positive, so height falls as down grows. */
  function correctBarometer(sample: InertialBarometerSample): InertialUpdateResult {
    if (fault) return { accepted: false, reason: 'filter-invalid', nis: null, dof: 1 }
    if (!baro || !sample || !finite(sample.heightM, 100000) || !finite(sample.variance, 1e4) || sample.variance <= 0) {
      updates.rejected++
      return { accepted: false, reason: 'invalid-input', nis: null, dof: 1 }
    }
    const h = Array.from({ length: n }, () => 0)
    h[P + 2] = -1
    h[BO] = 1
    const result = correct(h, [sample.heightM - datumHeight() - offset], [sample.variance], inertialEkfModel.barometerGate)
    if (result.accepted) { barometer.accepted++; barometer.consecutiveRejections = 0 }
    else if (result.reason === 'innovation-gate') barometer.consecutiveRejections++
    return result
  }

  /**
   * A known reference change, for example a new pressure setting: the measured height jumps by
   * stepM. The offset moves with it and keeps its uncertainty, so the jump is not read as motion.
   */
  function declareBarometerStep(stepM: number) {
    if (!baro || fault || !finite(stepM, 1e4)) return { accepted: false as const }
    offset += stepM
    barometer.steps++
    return { accepted: true as const, offsetM: offset }
  }

  /**
   * An unknown discontinuity, for example repeated gated samples after a sensor swap. Re-anchors the
   * offset to one sample and drops its correlation, so vertical position is not pulled by the jump.
   */
  function resetBarometerOffset(sample: InertialBarometerSample) {
    if (!baro || fault || !sample || !finite(sample.heightM, 100000) || !finite(sample.variance, 1e4) || sample.variance <= 0) return { accepted: false as const }
    const nextCov = Float64Array.from(cov)
    // Re-anchoring offset = heightM - datumHeight() makes delta_bo = v_baro + delta_pz,
    // so Cov(delta_bo, delta_x) = P[pz, :] and Var(delta_bo) = R_baro + P[pz, pz].
    for (let i = 0; i < n; i++) {
      if (i === BO) continue
      const c = cov[(P + 2) * n + i]!
      nextCov[BO * n + i] = c
      nextCov[i * n + BO] = c
    }
    nextCov[BO * n + BO] = sample.variance + cov[(P + 2) * n + P + 2]!
    symmetrize(nextCov, n)
    if (!cholesky(nextCov, n)) { fail('covariance-not-positive-definite'); return { accepted: false as const } }
    offset = sample.heightM - datumHeight()
    cov.set(nextCov)
    barometer.resets++
    barometer.consecutiveRejections = 0
    return { accepted: true as const, offsetM: offset }
  }

  function flowPrediction() {
    return predictOpticalFlow({ positionM: p, velocityMps: v, quaternionWxyz: q, gyroBiasRadS: bg }, rate, flowModel!)
  }

  function widen(rows: number[], count: number) {
    const h = Array.from({ length: count * n }, () => 0)
    for (let i = 0; i < count; i++) for (let k = 0; k < 15; k++) h[i * n + k] = rows[i * 15 + k]!
    return h
  }

  function flowResult(result: InertialUpdateResult) {
    if (result.accepted) opticalFlow.consecutiveRejections = 0
    else if (result.reason === 'innovation-gate' || result.reason === 'outside-flow-geometry') opticalFlow.consecutiveRejections++
    if (!result.accepted && result.reason === 'outside-flow-geometry') opticalFlow.outsideGeometry++
    return result
  }

  /** Optical flow at the current filter epoch, rotation compensated with the bias-corrected gyro. */
  function correctOpticalFlow(sample: InertialOpticalFlowSample): InertialUpdateResult {
    if (!flowModel || !sample || !Array.isArray(sample.flowRadS) || sample.flowRadS.length !== 2 || !sample.flowRadS.every(x => finite(x, 50)) || !finite(sample.variance, 100) || sample.variance <= 0) {
      updates.rejected++
      return { accepted: false, reason: 'invalid-input', nis: null, dof: 2 }
    }
    if (fault) return { accepted: false, reason: 'filter-invalid', nis: null, dof: 2 }
    const prediction = flowPrediction()
    if (!prediction.valid) { updates.rejected++; return flowResult({ accepted: false, reason: 'outside-flow-geometry', nis: null, dof: 2 }) }
    const residual = [sample.flowRadS[0] - prediction.flowRadS[0], sample.flowRadS[1] - prediction.flowRadS[1]]
    const result = flowResult(correct(widen(prediction.flowJacobian, 2), residual, [sample.variance, 0, 0, sample.variance], inertialEkfModel.opticalFlowGate))
    if (result.accepted) opticalFlow.flowAccepted++
    return result
  }

  /** Camera-frame velocity from visual-inertial odometry through declared extrinsics. */
  function correctVisualVelocity(sample: InertialVisualVelocitySample, options?: { replay?: boolean }): InertialUpdateResult {
    const count = !options?.replay
    const extrinsics = sample?.extrinsics, mount = extrinsics?.cameraToBodyWxyz
    if (!sample || !vec3(sample.velocityCameraMps, 1e3) || !positive3(sample.variance) || !extrinsics || !vec3(extrinsics.cameraBodyM, 10)
      || !Array.isArray(mount) || mount.length !== 4 || !mount.every(x => finite(x, 2)) || Math.abs(Math.hypot(...mount) - 1) > 1e-6) {
      if (count) updates.rejected++
      return { accepted: false, reason: 'invalid-input', nis: null, dof: 3 }
    }
    if (fault) return { accepted: false, reason: 'filter-invalid', nis: null, dof: 3 }
    const prediction = predictVisualVelocity({ velocityMps: v, quaternionWxyz: q, gyroBiasRadS: bg }, rate, extrinsics)
    const residual = sub(sample.velocityCameraMps, prediction.velocityCameraMps)
    const noise = [sample.variance[0], 0, 0, 0, sample.variance[1], 0, 0, 0, sample.variance[2]]
    return correct(widen(prediction.jacobian, 3), residual, noise, inertialEkfModel.visualVelocityGate, true, count)
  }

  /** Rangefinder distance along body +z to the declared ground. */
  function correctRange(sample: InertialRangeSample): InertialUpdateResult {
    if (!flowModel || !sample || !finite(sample.rangeM, 1e3) || !finite(sample.variance, 100) || sample.variance <= 0) {
      updates.rejected++
      return { accepted: false, reason: 'invalid-input', nis: null, dof: 1 }
    }
    if (fault) return { accepted: false, reason: 'filter-invalid', nis: null, dof: 1 }
    const prediction = flowPrediction()
    if (!prediction.valid || sample.rangeM < flowModel.minimumRangeM || sample.rangeM > flowModel.maximumRangeM) {
      updates.rejected++
      return flowResult({ accepted: false, reason: 'outside-flow-geometry', nis: null, dof: 1 })
    }
    const result = flowResult(correct(widen(prediction.rangeJacobian, 1), [sample.rangeM - prediction.rangeM], [sample.variance], inertialEkfModel.rangeGate))
    if (result.accepted) opticalFlow.rangeAccepted++
    return result
  }

  function state(): InertialEkfState {
    return { atUs, positionM: [...p], velocityMps: [...v], quaternionWxyz: [...q], gyroBiasRadS: [...bg], accelBiasMps2: [...ba], covariance: [...cov], rateRadS: [...rate], headingAtUs, consecutiveHeadingRejections: headingRejections, yawResets, barometerOffsetM: baro ? offset : null }
  }

  /** Restore a state previously returned by state(), e.g. to re-fuse a delayed measurement. */
  function restore(saved: InertialEkfState, options?: { counters?: { predictions: number, updates: { gnss: number, heading: number, rejected: number }, barometer?: { accepted: number, consecutiveRejections: number, steps: number, resets: number }, opticalFlow?: { flowAccepted: number, rangeAccepted: number, outsideGeometry: number, consecutiveRejections: number } } }) {
    if (!saved || !Number.isSafeInteger(saved.atUs) || saved.atUs < 0 || !vec3(saved.positionM) || !vec3(saved.velocityMps, 1e3) || !vec3(saved.gyroBiasRadS, 1) || !vec3(saved.accelBiasMps2, 10)
      || !Array.isArray(saved.quaternionWxyz) || saved.quaternionWxyz.length !== 4 || !saved.quaternionWxyz.every(x => Number.isFinite(x))
      || !Array.isArray(saved.covariance) || saved.covariance.length !== n * n || !saved.covariance.every(x => Number.isFinite(x))
      || !vec3(saved.rateRadS, 35) || (saved.headingAtUs !== null && (!Number.isSafeInteger(saved.headingAtUs) || saved.headingAtUs < 0 || saved.headingAtUs > saved.atUs))
      || !Number.isSafeInteger(saved.consecutiveHeadingRejections) || saved.consecutiveHeadingRejections < 0 || !Number.isSafeInteger(saved.yawResets) || saved.yawResets < 0
      || (baro ? !finite(saved.barometerOffsetM, 1e4) : saved.barometerOffsetM !== null)) {
      throw new TypeError('Invalid inertial EKF state')
    }
    const c = options?.counters
    if (c !== undefined && (!c || typeof c !== 'object' || !c.updates || typeof c.updates !== 'object'
      || ![c.predictions, c.updates.gnss, c.updates.heading, c.updates.rejected].every(x => Number.isSafeInteger(x) && x >= 0)
      || (c.barometer !== undefined && (!c.barometer || typeof c.barometer !== 'object' || ![c.barometer.accepted, c.barometer.consecutiveRejections, c.barometer.steps, c.barometer.resets].every(x => Number.isSafeInteger(x) && x >= 0)))
      || (c.opticalFlow !== undefined && (!c.opticalFlow || typeof c.opticalFlow !== 'object' || ![c.opticalFlow.flowAccepted, c.opticalFlow.rangeAccepted, c.opticalFlow.outsideGeometry, c.opticalFlow.consecutiveRejections].every(x => Number.isSafeInteger(x) && x >= 0))))) {
      throw new TypeError('Invalid inertial EKF counters')
    }
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (Math.abs(saved.covariance[i * n + j]! - saved.covariance[j * n + i]!) > 1e-9) throw new TypeError('Invalid inertial EKF state')
      }
    }
    if (!choleskyInto(saved.covariance, n, cholScratch)) throw new TypeError('Invalid inertial EKF state')
    let nextQ: Quaternion
    try { nextQ = normalizeQuaternion([...saved.quaternionWxyz] as Quaternion) }
    catch { throw new TypeError('Invalid inertial EKF state') }
    atUs = saved.atUs
    p = [...saved.positionM]; v = [...saved.velocityMps]; q = nextQ
    bg = [...saved.gyroBiasRadS]; ba = [...saved.accelBiasMps2]; cov.set(saved.covariance)
    rate = [...saved.rateRadS]; headingAtUs = saved.headingAtUs
    headingRejections = saved.consecutiveHeadingRejections; yawResets = saved.yawResets
    if (baro) offset = saved.barometerOffsetM!
    if (c) {
      predictions = c.predictions
      updates.gnss = c.updates.gnss
      updates.heading = c.updates.heading
      updates.rejected = c.updates.rejected
      if (c.barometer) Object.assign(barometer, c.barometer)
      if (c.opticalFlow) Object.assign(opticalFlow, c.opticalFlow)
    }
    fault = null
  }

  function snapshot() {
    const sigma = (i: number) => Math.sqrt(cov[i * n + i]!)
    return {
      model: inertialEkfModel.version,
      atUs,
      valid: fault === null,
      fault,
      positionM: [...p] as SensorVector,
      velocityMps: [...v] as SensorVector,
      quaternionWxyz: [...q] as Quaternion,
      eulerRad: quaternionEuler(q),
      gyroBiasRadS: [...bg] as SensorVector,
      accelBiasMps2: [...ba] as SensorVector,
      sigma: {
        positionM: [sigma(P), sigma(P + 1), sigma(P + 2)] as SensorVector,
        velocityMps: [sigma(V), sigma(V + 1), sigma(V + 2)] as SensorVector,
        attitudeRad: [sigma(TH), sigma(TH + 1), sigma(TH + 2)] as SensorVector,
        gyroBiasRadS: [sigma(BG), sigma(BG + 1), sigma(BG + 2)] as SensorVector,
        accelBiasMps2: [sigma(BA), sigma(BA + 1), sigma(BA + 2)] as SensorVector,
      },
      predictions,
      updates: { ...updates },
      /** A declared heading source was fused recently. GNSS-only yaw remains motion-dependent. */
      headingObserved: headingAtUs !== null && atUs - headingAtUs <= inertialEkfModel.headingMaximumAgeUs,
      headingAgeUs: headingAtUs === null ? null : atUs - headingAtUs,
      consecutiveHeadingRejections: headingRejections,
      yawResets,
      barometer: baro ? { datum: baro.datum, offsetM: offset, sigmaM: sigma(BO), ...barometer } : null,
      opticalFlow: flowModel ? { ...opticalFlow } : null,
      evidence: 'fixture-simulation' as const,
      physicalFlightEnabled: false as const,
    }
  }

  return { predict, predictDelta, correctGnss, testGnss, correctVisualVelocity, correctHeading, correctMagnetometer, correctBarometer, correctOpticalFlow, correctRange, declareBarometerStep, resetBarometerOffset, resetYaw, state, restore, snapshot }
}

export type InertialEkf = ReturnType<typeof createInertialEkf>
