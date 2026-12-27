import { symmetricEigen3 } from '../internal/math'
import type { SensorVector } from '../sensors/types'
import type { Quaternion } from './frames'
import { rotateBodyToNed } from './frames'

/**
 * Camera-to-body rotation and latency for visual-inertial odometry.
 *
 * `estimateCameraRotation` solves Wahba's problem with Horn's quaternion method: the rotation C
 * minimising the sum of |body - C camera|^2 over paired vectors. It refuses when the camera vectors
 * do not span at least two directions, where a rotation about the single direction would be
 * unobservable.
 *
 * Pair the camera's angular rate with the bias-corrected gyro: omega_body = C omega_camera holds
 * without the filter's heading. Pairing camera velocity with the filter's body velocity instead
 * leaves a filter heading error indistinguishable from a mounting yaw error; the seeded campaign
 * measured that spread at 0.3 to 5 degrees.
 *
 * `estimateCameraLatency` fits the rotation at each candidate latency, pairing each sample with the
 * body vector that many microseconds before its arrival, and keeps the smallest residual.
 */
export const vioCalibrationPolicy = Object.freeze({
  minimumSamples: 50,
  /** Smallest scatter eigenvalue over the largest; below this the directions do not span a plane. */
  minimumExcitationRatio: 0.02,
})

export interface CameraRotationEstimate {
  cameraToBodyWxyz: Quaternion
  /** Root mean square of |body - C camera| after the fit, in the vectors' own unit. */
  residualRms: number
  excitationRatio: number
  samples: number
}

/** Eigen decomposition of a small symmetric matrix by cyclic Jacobi rotations. */
function symmetricEigen(input: number[], n: number): { values: number[], vectors: number[] } {
  const a = [...input], v: number[] = Array.from({ length: n * n }, (_, i) => (i % (n + 1) === 0 ? 1 : 0))
  for (let sweep = 0; sweep < 64; sweep++) {
    let off = 0
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p * n + q]! ** 2
    if (off < 1e-30) break
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = a[p * n + q]!
        if (Math.abs(apq) < 1e-300) continue
        const theta = (a[q * n + q]! - a[p * n + p]!) / (2 * apq)
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c
        for (let k = 0; k < n; k++) {
          const akp = a[k * n + p]!, akq = a[k * n + q]!
          a[k * n + p] = c * akp - s * akq
          a[k * n + q] = s * akp + c * akq
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p * n + k]!, aqk = a[q * n + k]!
          a[p * n + k] = c * apk - s * aqk
          a[q * n + k] = s * apk + c * aqk
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k * n + p]!, vkq = v[k * n + q]!
          v[k * n + p] = c * vkp - s * vkq
          v[k * n + q] = s * vkp + c * vkq
        }
      }
    }
  }
  return { values: Array.from({ length: n }, (_, i) => a[i * n + i]!), vectors: v }
}

/**
 * With `center`, both sets are shifted to zero mean before the fit, so a constant offset such as a
 * residual gyro bias does not bend the rotation. Leave it off for velocities, whose mean is signal.
 */
export function estimateCameraRotation(pairs: readonly { camera: SensorVector, body: SensorVector }[], options: { center?: boolean } = {}, policy = vioCalibrationPolicy): CameraRotationEstimate | null {
  const finite = pairs.filter(pair => [...pair.camera, ...pair.body].every(Number.isFinite))
  if (finite.length < policy.minimumSamples) return null
  const mean = (pick: (pair: typeof finite[number]) => SensorVector) => [0, 1, 2].map(i => options.center ? finite.reduce((sum, pair) => sum + pick(pair)[i]!, 0) / finite.length : 0)
  const cameraMean = mean(pair => pair.camera), bodyMean = mean(pair => pair.body)
  const usable = finite.map(pair => ({ camera: pair.camera.map((x, i) => x - cameraMean[i]!) as SensorVector, body: pair.body.map((x, i) => x - bodyMean[i]!) as SensorVector }))
  const s = Array.from({ length: 9 }, () => 0), scatter = Array.from({ length: 9 }, () => 0), bodyScatter = Array.from({ length: 9 }, () => 0)
  for (const { camera: c, body: b } of usable) {
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        s[i * 3 + j]! += c[i]! * b[j]!
        scatter[i * 3 + j]! += c[i]! * c[j]!
        bodyScatter[i * 3 + j]! += b[i]! * b[j]!
      }
    }
  }
  const spread = symmetricEigen3(scatter).values
  const bodySpread = symmetricEigen3(bodyScatter).values
  const cameraExcitation = spread[2]! > 1e-12 ? spread[1]! / spread[2]! : 0
  const bodyExcitation = bodySpread[2]! > 1e-12 ? bodySpread[1]! / bodySpread[2]! : 0
  const excitationRatio = Math.min(cameraExcitation, bodyExcitation)
  if (!(excitationRatio >= policy.minimumExcitationRatio)) return null
  const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = s as [number, number, number, number, number, number, number, number, number]
  const horn = [
    xx + yy + zz, yz - zy, zx - xz, xy - yx,
    yz - zy, xx - yy - zz, xy + yx, zx + xz,
    zx - xz, xy + yx, -xx + yy - zz, yz + zy,
    xy - yx, zx + xz, yz + zy, -xx - yy + zz,
  ]
  const { values, vectors } = symmetricEigen(horn, 4)
  const maxEigen = Math.max(...values)
  if (!(maxEigen > 0)) return null
  const best = values.indexOf(maxEigen)
  let q = [0, 1, 2, 3].map(i => vectors[i * 4 + best]!) as Quaternion
  const norm = Math.hypot(...q)
  if (!(norm > 1e-12 && Number.isFinite(norm))) return null
  q = q.map(x => x / norm * (q[0] < 0 ? -1 : 1)) as Quaternion
  let residual = 0
  for (const { camera, body } of usable) {
    const r = rotateBodyToNed(q, camera)
    residual += (body[0] - r[0]) ** 2 + (body[1] - r[1]) ** 2 + (body[2] - r[2]) ** 2
  }
  return { cameraToBodyWxyz: q, residualRms: Math.sqrt(residual / usable.length), excitationRatio, samples: usable.length }
}

export interface CameraLatencyEstimate extends CameraRotationEstimate { latencyUs: number }

/**
 * Joint latency and rotation by search. `bodyAt(atUs)` returns the body-frame vector at an IMU
 * epoch, such as the bias-corrected gyro, or null outside its history.
 */
export function estimateCameraLatency(samples: readonly { arrivedAtUs: number, camera: SensorVector }[], bodyAt: (atUs: number) => SensorVector | null, candidatesUs: readonly number[], options: { center?: boolean } = {}): CameraLatencyEstimate | null {
  let best: CameraLatencyEstimate | null = null
  for (const latencyUs of candidatesUs) {
    if (!Number.isFinite(latencyUs)) continue
    const pairs = samples.flatMap((sample) => {
      if (!Number.isFinite(sample.arrivedAtUs)) return []
      const body = bodyAt(sample.arrivedAtUs - latencyUs)
      return body ? [{ camera: sample.camera, body }] : []
    })
    const fit = estimateCameraRotation(pairs, options)
    if (fit && (!best || fit.residualRms < best.residualRms)) best = { ...fit, latencyUs }
  }
  return best
}

/** Angle between two rotations, in radians. */
export function rotationAngleRad(a: Quaternion, b: Quaternion): number {
  if (!Array.isArray(a) || a.length !== 4 || !a.every(Number.isFinite) || !Array.isArray(b) || b.length !== 4 || !b.every(Number.isFinite)) {
    throw new RangeError('Invalid quaternion for rotation angle')
  }
  const na = Math.hypot(a[0], a[1], a[2], a[3]), nb = Math.hypot(b[0], b[1], b[2], b[3])
  if (!(na > 0) || !(nb > 0)) throw new RangeError('Zero-norm quaternion')
  const dot = Math.abs((a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]) / (na * nb))
  return 2 * Math.acos(Math.min(1, dot))
}
