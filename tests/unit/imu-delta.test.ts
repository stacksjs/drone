import type { SensorVector } from '../../resources/functions/drone/sensors/types'
import type { Motion } from '../fixtures/estimation/imu-motion'
import { expect, test } from 'bun:test'
import { multiplyQuaternion, normalizeQuaternion } from '../../resources/functions/drone/estimation/frames'
import { createImuDeltaAccumulator, imuDeltaModel } from '../../resources/functions/drone/estimation/imu-delta'
import { attitudeError, createInertialEkf, quaternionMatrix, quaternionRotationVector, rotationQuaternion } from '../../resources/functions/drone/estimation/inertial-ekf'
import { coningMotion, increments, quadrature, scullingMotion, trueDeltaAngle, trueDeltaVelocity } from '../fixtures/estimation/imu-motion'

const gravity = 9.80665
const distance = (a: SensorVector, b: SensorVector) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/** 1 kHz increments taken every 10 ms for one second; worst interval errors and the composed attitude drift. */
function accumulate(motion: Motion, compensate: boolean) {
  const accumulator = createImuDeltaAccumulator(0, { compensate })
  const samples = increments(motion, 0, 1000, 1000)
  let attitude = motion.attitude(0), angle = 0, velocity = 0
  for (let k = 0; k < 100; k++) {
    for (const sample of samples.slice(k * 10, k * 10 + 10)) expect(accumulator.add(sample)).toEqual({ accepted: true })
    const delta = accumulator.take()!
    expect([delta.fromUs, delta.atUs, delta.increments]).toEqual([k * 10000, (k + 1) * 10000, 10])
    angle = Math.max(angle, distance(delta.deltaAngleRad, trueDeltaAngle(motion, delta.fromUs / 1e6, delta.atUs / 1e6)))
    velocity = Math.max(velocity, distance(delta.deltaVelocityMps, trueDeltaVelocity(motion, delta.fromUs / 1e6, delta.atUs / 1e6)))
    attitude = normalizeQuaternion(multiplyQuaternion(attitude, rotationQuaternion(delta.deltaAngleRad)))
  }
  return { angle, velocity, drift: Math.hypot(...attitudeError(attitude, motion.attitude(1))) }
}

/** A hovering vehicle whose body cones: the accelerometer sees gravity rotate, world force is constant. */
function hoverConing(halfAngleRad: number, frequencyHz: number): Motion {
  const cone = coningMotion(halfAngleRad, frequencyHz)
  return { ...cone, force: (t) => { const r = quaternionMatrix(cone.attitude(t)); return [-gravity * r[6]!, -gravity * r[7]!, -gravity * r[8]!] } }
}

test('the fixture quadrature reproduces the analytic attitude it integrates', () => {
  // A constant rate about a fixed axis has an exact rotation vector, with no coning to resolve.
  const accumulator = createImuDeltaAccumulator(0)
  for (let k = 1; k <= 10; k++) accumulator.add({ atUs: k * 1000, deltaAngleRad: [0.001, -0.002, 0.0005], deltaVelocityMps: [0, 0, 0] })
  const delta = accumulator.take()!
  expect(delta.coningRad).toBeLessThan(1e-18)
  delta.deltaAngleRad.forEach((v, i) => expect(v).toBeCloseTo([0.01, -0.02, 0.005][i]!, 15))
  // Increments of the coning body rate compose to the analytic attitude at 1e-12 when taken one at a time.
  const motion = coningMotion(0.02, 10)
  let attitude = motion.attitude(0)
  for (const sample of increments(motion, 0, 100, 1000)) attitude = normalizeQuaternion(multiplyQuaternion(attitude, rotationQuaternion(sample.deltaAngleRad)))
  expect(Math.hypot(...attitudeError(attitude, motion.attitude(0.1)))).toBeLessThan(2e-8)
})

test('coning compensation removes the drift of summed rate increments', () => {
  const motion = coningMotion(0.02, 10)
  const corrected = accumulate(motion, true), summed = accumulate(motion, false)
  expect(summed.drift).toBeGreaterThan(5e-4)
  expect(corrected.drift).toBeLessThan(5e-8)
  expect(summed.angle).toBeGreaterThan(5e-6)
  expect(corrected.angle).toBeLessThan(2e-8)
})

test('rotation and sculling compensation recover the velocity change in the start frame', () => {
  const motion = scullingMotion(0.02, 5, 10)
  const corrected = accumulate(motion, true), summed = accumulate(motion, false)
  expect(summed.velocity).toBeGreaterThan(1e-4)
  expect(corrected.velocity).toBeLessThan(1e-7)
  // The rectified sculling term is a steady z bias in a fixed frame without compensation.
  const vertical = (compensate: boolean) => {
    const accumulator = createImuDeltaAccumulator(0, { compensate })
    let sum = 0
    for (const [k, sample] of increments(motion, 0, 1000, 1000).entries()) {
      accumulator.add(sample)
      if ((k + 1) % 10) continue
      const delta = accumulator.take()!
      const r = quaternionMatrix(motion.attitude(delta.fromUs / 1e6))
      sum += r[6]! * delta.deltaVelocityMps[0] + r[7]! * delta.deltaVelocityMps[1] + r[8]! * delta.deltaVelocityMps[2]
    }
    return sum
  }
  const truth = trueDeltaVelocity(motion, 0, 1)
  const truthVertical = quaternionMatrix(motion.attitude(0)).slice(6).reduce((s, v, i) => s + v * truth[i]!, 0)
  expect(Math.abs(vertical(false) - truthVertical)).toBeGreaterThan(1e-3)
  expect(Math.abs(vertical(true) - truthVertical)).toBeLessThan(5e-6)
})

test('the second-order term removes the vertical bias of coning under gravity', () => {
  const motion = hoverConing(0.01, 20)
  const accumulator = createImuDeltaAccumulator(0)
  let vertical = 0
  for (const [k, sample] of increments(motion, 0, 1000, 200).entries()) {
    accumulator.add(sample)
    if ((k + 1) % 10) continue
    const delta = accumulator.take()!
    const r = quaternionMatrix(motion.attitude(delta.fromUs / 1e6))
    vertical += r[6]! * delta.deltaVelocityMps[0] + r[7]! * delta.deltaVelocityMps[1] + r[8]! * delta.deltaVelocityMps[2]
  }
  // First-order Savage alone leaves -4.8e-5 m/s over these 0.2 s.
  expect(Math.abs(vertical + gravity * 0.2)).toBeLessThan(5e-7)
})

test('the accumulator refuses bad, reversed, gapped or overfull input and restarts cleanly', () => {
  const accumulator = createImuDeltaAccumulator(1000)
  const ok = (atUs: number) => ({ atUs, deltaAngleRad: [0.001, 0, 0] as SensorVector, deltaVelocityMps: [0, 0, -0.01] as SensorVector })
  expect(accumulator.take()).toBeNull()
  expect(accumulator.add({ ...ok(2000), deltaAngleRad: [Number.NaN, 0, 0] })).toEqual({ accepted: false, reason: 'invalid-increment' })
  expect(accumulator.add({ ...ok(2000), deltaAngleRad: [imuDeltaModel.maximumDeltaAngleRad * 1.01, 0, 0] })).toEqual({ accepted: false, reason: 'invalid-increment' })
  expect(accumulator.add(ok(1000))).toEqual({ accepted: false, reason: 'time-reversal' })
  expect(accumulator.add(ok(12_001))).toEqual({ accepted: false, reason: 'increment-gap' })
  for (let k = 1; k <= 50; k++) expect(accumulator.add(ok(1000 + k * 1000))).toEqual({ accepted: true })
  expect(accumulator.add(ok(52_000))).toEqual({ accepted: false, reason: 'interval-full' })
  expect(accumulator.pending()).toBe(50)
  const full = accumulator.take()!
  expect(full.deltaAngleRad[0]).toBeCloseTo(0.05, 15)
  expect([full.fromUs, full.atUs]).toEqual([1000, 51_000])
  // After a gap the missing motion is unknown: restart discards the partial interval and the slope history.
  accumulator.add(ok(52_000))
  accumulator.restart(80_000)
  expect(accumulator.pending()).toBe(0)
  expect(accumulator.take()).toBeNull()
  expect(() => accumulator.restart(79_000)).toThrow()
  expect(accumulator.add(ok(81_000))).toEqual({ accepted: true })
  expect(accumulator.take()!.fromUs).toBe(80_000)
  const short = createImuDeltaAccumulator(0)
  for (let k = 1; k <= imuDeltaModel.maximumIncrements; k++) expect(short.add(ok(k * 500))).toEqual({ accepted: true })
  expect(short.add(ok(65 * 500))).toEqual({ accepted: false, reason: 'interval-full' })
  expect(() => createImuDeltaAccumulator(-1)).toThrow()
})

const noise = { gyroDensity: 1e-4, accelDensity: 1e-3, gyroBiasWalk: 1e-6, accelBiasWalk: 1e-5 }
function filter(motion: Motion) {
  return createInertialEkf(noise, { atUs: 0, positionM: [0, 0, 0], velocityMps: [0, 0, 0], quaternionWxyz: motion.attitude(0), sigma: { positionM: 0.1, velocityMps: 0.1, attitudeRad: [0.01, 0.01, 0.01], gyroBiasRadS: 1e-3, accelBiasMps2: 0.01 } })
}

test('the EKF propagates accumulated deltas and refuses a discontinuous one', () => {
  const ekf = filter(coningMotion(0, 1))
  expect(ekf.predictDelta({ fromUs: 0, atUs: 10_000, deltaAngleRad: [0.01, 0, 0], deltaVelocityMps: [0, 0, -gravity * 0.01], increments: 10, coningRad: 0, rotationAndScullingMps: 0 })).toEqual({ accepted: true })
  expect(quaternionRotationVector(ekf.state().quaternionWxyz)[0]).toBeCloseTo(0.01, 12)
  expect(Math.hypot(...ekf.state().velocityMps)).toBeLessThan(1e-12)
  expect(ekf.predictDelta({ fromUs: 12_000, atUs: 20_000, deltaAngleRad: [0, 0, 0], deltaVelocityMps: [0, 0, 0], increments: 1, coningRad: 0, rotationAndScullingMps: 0 })).toEqual({ accepted: false, reason: 'imu-delta-discontinuity' })
  expect(ekf.snapshot().fault).toBe('imu-delta-discontinuity')
  expect(ekf.predictDelta({ fromUs: 10_000, atUs: 20_000, deltaAngleRad: [0, 0, 0], deltaVelocityMps: [0, 0, 0], increments: 1, coningRad: 0, rotationAndScullingMps: 0 })).toEqual({ accepted: false, reason: 'filter-invalid' })
})

// Ten seconds of unaided hover with coning vibration: point samples alias, summed increments drift in yaw.
test('compensated 1 kHz deltas keep an unaided hover where point samples and summed increments drift', () => {
  for (const frequencyHz of [20, 45]) {
    const motion = hoverConing(0.01, frequencyHz)
    const point = filter(motion)
    for (let k = 1; k <= 1000; k++) {
      const t = (k - 1) / 100
      expect(point.predict({ atUs: k * 10_000, angularRateRadS: motion.rate(t), specificForceMps2: motion.force(t) })).toEqual({ accepted: true })
    }
    const run = (compensate: boolean) => {
      const ekf = filter(motion), accumulator = createImuDeltaAccumulator(0, { compensate })
      for (let k = 0; k < 10_000; k++) {
        accumulator.add({ atUs: (k + 1) * 1000, deltaAngleRad: quadrature(motion.rate, k / 1000, (k + 1) / 1000), deltaVelocityMps: quadrature(motion.force, k / 1000, (k + 1) / 1000) })
        if ((k + 1) % 10 === 0) expect(ekf.predictDelta(accumulator.take()!)).toEqual({ accepted: true })
      }
      return ekf
    }
    const summed = run(false), corrected = run(true)
    const error = (ekf: ReturnType<typeof filter>) => ({ attitude: Math.hypot(...attitudeError(ekf.state().quaternionWxyz, motion.attitude(10))), position: Math.hypot(...ekf.state().positionM) })
    expect(error(point).position).toBeGreaterThan(1)
    expect(error(summed).attitude).toBeGreaterThan(1e-2)
    expect(error(corrected).attitude).toBeLessThan(1e-4)
    expect(error(corrected).position).toBeLessThan(1e-3)
    expect(error(corrected).position).toBeLessThan(error(summed).position / 25)
  }
}, 60_000)
