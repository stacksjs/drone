import { expect, test } from 'bun:test'
import { createInertialEkf, rotationQuaternion } from '../../resources/functions/drone/estimation/inertial-ekf'
import { applyMagnetometerCalibration, calibrateMagnetometer, symmetricEigen3 } from '../../resources/functions/drone/estimation/magnetometer-calibration'
import { campaign, seededNormal } from '../fixtures/estimation/inertial-monte-carlo'

type V3 = [number, number, number]
const field: V3 = [0.18, 0.03, 0.42]
const strength = Math.hypot(...field)
// True distortion: raw = S * body + hardIron. S is symmetric, as an ellipsoid fit can only recover
// the soft-iron effect up to a rotation.
const soft = [1.1, 0.05, -0.02, 0.05, 0.93, 0.03, -0.02, 0.03, 1.02]
const hard: V3 = [0.12, -0.08, 0.2]
const mul = (m: number[], x: V3): V3 => [0, 1, 2].map(i => m[i * 3]! * x[0] + m[i * 3 + 1]! * x[1] + m[i * 3 + 2]! * x[2]) as V3
const toBody = (q: number[], v: V3): V3 => {
  const [w, x, y, z] = [q[0]!, -q[1]!, -q[2]!, -q[3]!]
  const t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])] as V3
  return [v[0] + w * t[0] + y * t[2] - z * t[1], v[1] + w * t[1] + z * t[0] - x * t[2], v[2] + w * t[2] + x * t[1] - y * t[0]]
}
function raw(q: number[], normal: () => number, noise = 0.002): V3 {
  const distorted = mul(soft, toBody(q, field))
  return distorted.map((x, i) => x + hard[i]! + noise * normal()) as V3
}
function tumble(count: number, seed: number, planar = false) {
  const normal = seededNormal(seed)
  return Array.from({ length: count }, () => {
    const axis: V3 = planar ? [0, 0, 1] : [normal(), normal(), normal()]
    const length = Math.hypot(...axis)
    const angle = Math.PI * 2 * Math.abs(normal() % 1)
    return rotationQuaternion(axis.map(x => x / length * angle) as V3)
  })
}

test('an ellipsoid fit recovers hard and soft iron from a tumbled sensor', () => {
  const normal = seededNormal(5)
  const samples = tumble(400, 6).map(q => raw(q, normal))
  const result = calibrateMagnetometer(samples, { fieldGauss: strength })
  if (!result.accepted) throw new Error(`Calibration refused: ${result.reason}`)
  const { calibration } = result
  calibration.hardIronGauss.forEach((value, i) => expect(Math.abs(value - hard[i]!)).toBeLessThan(0.004))
  // softIron * S should be the identity for a symmetric distortion.
  const product = [0, 1, 2].flatMap(i => [0, 1, 2].map(j => [0, 1, 2].reduce((sum, k) => sum + calibration.softIron[i * 3 + k]! * soft[k * 3 + j]!, 0)))
  product.forEach((value, index) => expect(Math.abs(value - (index % 4 === 0 ? 1 : 0))).toBeLessThan(0.01))
  expect(calibration.residualRmsGauss).toBeLessThan(0.004)
  expect(calibration.coverage).toBeGreaterThan(0.2)
  // Calibrated readings recover the body field direction, not only its norm.
  for (const q of tumble(20, 7)) {
    const corrected = applyMagnetometerCalibration(calibration, raw(q, () => 0, 0))
    toBody(q, field).forEach((value, i) => expect(Math.abs(corrected[i]! - value)).toBeLessThan(0.006))
  }
})

test('a fit from rotation about one axis is refused for coverage instead of guessing', () => {
  const normal = seededNormal(8)
  const result = calibrateMagnetometer(tumble(400, 9, true).map(q => raw(q, normal)), { fieldGauss: strength })
  expect(result).toMatchObject({ accepted: false, reason: 'insufficient-coverage' })
  if (result.accepted) throw new Error('Expected a refusal')
  expect(result.coverage).toBeLessThan(0.05)
})

test('too few, malformed or inconsistent samples are refused', () => {
  const normal = seededNormal(10)
  const good = tumble(200, 11).map(q => raw(q, normal))
  expect(calibrateMagnetometer(good.slice(0, 49), { fieldGauss: strength })).toMatchObject({ accepted: false, reason: 'insufficient-samples' })
  expect(calibrateMagnetometer([...good.slice(0, 60), [Number.NaN, 0, 0]], { fieldGauss: strength })).toMatchObject({ accepted: false, reason: 'invalid-input' })
  expect(calibrateMagnetometer(good, { fieldGauss: 0 })).toMatchObject({ accepted: false, reason: 'invalid-input' })
  // Heavy noise (motor current, nearby steel moving with the sensor) exceeds the residual tolerance.
  const noisy = tumble(200, 12).map(q => raw(q, normal, 0.05))
  const result = calibrateMagnetometer(noisy, { fieldGauss: strength })
  expect(result).toMatchObject({ accepted: false })
  if (result.accepted) throw new Error('Expected a refusal')
  expect(['residual-too-large', 'not-an-ellipsoid', 'ill-conditioned']).toContain(result.reason)
})

test('calibrated readings give the filter the true heading while raw readings are refused as disturbed', () => {
  const normal = seededNormal(13)
  const result = calibrateMagnetometer(tumble(400, 14).map(q => raw(q, normal)), { fieldGauss: strength })
  if (!result.accepted) throw new Error('Calibration refused')
  const truth = rotationQuaternion([0.05, -0.04, 0.6])
  const make = () => createInertialEkf(campaign.noise, { atUs: 0, positionM: [0, 0, 0], velocityMps: [0, 0, 0], quaternionWxyz: rotationQuaternion([0.05, -0.04, 0.4]), sigma: { positionM: 1, velocityMps: 0.2, attitudeRad: [0.01, 0.01, 0.3], gyroBiasRadS: 0.003, accelBiasMps2: 0.05 } })
  const calibrated = make(), uncalibrated = make()
  for (let k = 0; k < 10; k++) {
    const reading = raw(truth, normal)
    expect(calibrated.correctMagnetometer({ fieldBodyGauss: applyMagnetometerCalibration(result.calibration, reading), sigmaGauss: 0.004, referenceNedGauss: field }).accepted).toBe(true)
    expect(uncalibrated.correctMagnetometer({ fieldBodyGauss: reading, sigmaGauss: 0.004, referenceNedGauss: field })).toMatchObject({ accepted: false, reason: 'magnetic-disturbance' })
  }
  const yaw = (q: number[]) => Math.atan2(2 * (q[0]! * q[3]! + q[1]! * q[2]!), 1 - 2 * (q[2]! ** 2 + q[3]! ** 2))
  expect(Math.abs(calibrated.snapshot().eulerRad[2] - yaw(truth))).toBeLessThan(0.02)
})

test('the symmetric eigen solver returns ascending values with orthonormal vectors', () => {
  const { values, vectors } = symmetricEigen3([4, 1, 0.5, 1, 3, 0.2, 0.5, 0.2, 1])
  expect(values[0]).toBeLessThan(values[1])
  expect(values[1]).toBeLessThan(values[2])
  expect(values.reduce((a, b) => a + b, 0)).toBeCloseTo(8, 10)
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    const dot = [0, 1, 2].reduce((sum, k) => sum + vectors[k * 3 + i]! * vectors[k * 3 + j]!, 0)
    expect(dot).toBeCloseTo(i === j ? 1 : 0, 10)
  }
})
