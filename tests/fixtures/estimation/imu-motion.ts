import type { Quaternion } from '../../../resources/functions/drone/estimation/frames'
import type { ImuIncrement } from '../../../resources/functions/drone/estimation/imu-delta'
import type { SensorVector } from '../../../resources/functions/drone/sensors/types'
import { multiplyQuaternion, normalizeQuaternion } from '../../../resources/functions/drone/estimation/frames'
import { quaternionMatrix, quaternionRotationVector } from '../../../resources/functions/drone/estimation/inertial-ekf'

/**
 * Analytic body motions with known attitude, body rate and specific force, and independent
 * device increments by 5-point Gauss-Legendre quadrature of the analytic rate and force.
 */
export interface Motion {
  attitude: (t: number) => Quaternion
  /** Body rate, from the analytic attitude derivative. */
  rate: (t: number) => SensorVector
  /** Specific force in body axes. */
  force: (t: number) => SensorVector
}

const nodes = [-0.906179845938664, -0.538469310105683, 0, 0.538469310105683, 0.906179845938664]
const weights = [0.236926885056189, 0.478628670499366, 0.568888888888889, 0.478628670499366, 0.236926885056189]

export function quadrature(f: (t: number) => SensorVector, a: number, b: number, pieces = 1): SensorVector {
  const out: SensorVector = [0, 0, 0]
  const h = (b - a) / pieces
  for (let p = 0; p < pieces; p++) {
    const mid = a + (p + 0.5) * h
    for (const [i, x] of nodes.entries()) {
      const v = f(mid + x * h / 2)
      for (let k = 0; k < 3; k++) out[k]! += weights[i]! * v[k]! * h / 2
    }
  }
  return out
}

const conjugate = (q: Quaternion): Quaternion => [q[0], -q[1], -q[2], -q[3]]

/** Body rate from q and dq/dt: omega = 2 vec(q* dq). */
function bodyRate(q: Quaternion, dq: Quaternion): SensorVector {
  const p = multiplyQuaternion(conjugate(q), dq)
  return [2 * p[1], 2 * p[2], 2 * p[3]]
}

/**
 * Classical coning: the body x/y axis rotation of half-angle a precesses at angular frequency w.
 * The true attitude stays bounded, but summing rate increments drifts about z.
 */
export function coningMotion(halfAngleRad: number, frequencyHz: number): Motion {
  const w = 2 * Math.PI * frequencyHz, c = Math.cos(halfAngleRad / 2), s = Math.sin(halfAngleRad / 2)
  const attitude = (t: number): Quaternion => [c, s * Math.cos(w * t), s * Math.sin(w * t), 0]
  return {
    attitude,
    rate: t => bodyRate(attitude(t), [0, -s * w * Math.sin(w * t), s * w * Math.cos(w * t), 0]),
    force: () => [0, 0, 0],
  }
}

/**
 * Classical sculling: angular oscillation about x with amplitude A in phase with a specific-force
 * oscillation along body y of amplitude B. The body-frame mean force is zero, but the force
 * resolved in a fixed frame rectifies onto z.
 */
export function scullingMotion(amplitudeRad: number, forceMps2: number, frequencyHz: number): Motion {
  const w = 2 * Math.PI * frequencyHz
  const attitude = (t: number): Quaternion => [Math.cos(amplitudeRad * Math.sin(w * t) / 2), Math.sin(amplitudeRad * Math.sin(w * t) / 2), 0, 0]
  return {
    attitude,
    rate: t => [amplitudeRad * w * Math.cos(w * t), 0, 0],
    force: t => [0, forceMps2 * Math.sin(w * t), 0],
  }
}

/** Device increments over [t0, t0 + count * dt]. */
export function increments(motion: Motion, startUs: number, periodUs: number, count: number): ImuIncrement[] {
  return Array.from({ length: count }, (_, k) => {
    const a = (startUs + k * periodUs) / 1e6, b = (startUs + (k + 1) * periodUs) / 1e6
    return { atUs: startUs + (k + 1) * periodUs, deltaAngleRad: quadrature(motion.rate, a, b), deltaVelocityMps: quadrature(motion.force, a, b) }
  })
}

/** True rotation vector from the body frame at t0 to the body frame at t1. */
export function trueDeltaAngle(motion: Motion, t0: number, t1: number): SensorVector {
  return quaternionRotationVector(normalizeQuaternion(multiplyQuaternion(conjugate(motion.attitude(t0)), motion.attitude(t1))))
}

/** True specific-force velocity change resolved in the body frame at t0. */
export function trueDeltaVelocity(motion: Motion, t0: number, t1: number): SensorVector {
  const start = conjugate(motion.attitude(t0))
  return quadrature((t) => {
    const r = quaternionMatrix(normalizeQuaternion(multiplyQuaternion(start, motion.attitude(t))))
    const f = motion.force(t)
    return [0, 1, 2].map(i => r[i * 3]! * f[0] + r[i * 3 + 1]! * f[1] + r[i * 3 + 2]! * f[2]) as SensorVector
  }, t0, t1, 40)
}
