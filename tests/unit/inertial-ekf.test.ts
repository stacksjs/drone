import { expect, test } from 'bun:test'
import { attitudeError, cholesky, createInertialEkf, inertialEkfModel, rotationQuaternion } from '../../resources/functions/drone/estimation/inertial-ekf'
import { campaign, chiSquareQuantile, runInertialMonteCarlo } from '../fixtures/estimation/inertial-monte-carlo'

type V3 = [number, number, number]
const noise = campaign.noise
const level = (overrides: Partial<Parameters<typeof createInertialEkf>[1]> = {}) => createInertialEkf(noise, {
  atUs: 0,
  positionM: [0, 0, 0],
  velocityMps: [0, 0, 0],
  quaternionWxyz: [1, 0, 0, 0],
  sigma: { positionM: 1, velocityMps: 0.2, attitudeRad: [0.02, 0.02, 0.2], gyroBiasRadS: 0.003, accelBiasMps2: 0.05 },
  ...overrides,
})
const rest = (atUs: number) => ({ atUs, angularRateRadS: [0, 0, 0] as V3, specificForceMps2: [0, 0, -9.80665] as V3 })
const gnssAtOrigin = { positionM: [0, 0, 0] as V3, velocityMps: [0, 0, 0] as V3, positionVariance: [0.25, 0.25, 1] as V3, velocityVariance: [0.01, 0.01, 0.02] as V3 }

// Seeded campaign: truth, biases and noise drawn from the declared model. Consistency means the
// reported covariance matches the actual error distribution, not that the model is physically right.
test('Monte Carlo NEES and NIS stay inside chi-square bounds for the full 15-state covariance', () => {
  const runs = 30
  const report = runInertialMonteCarlo(runs)
  const lower = chiSquareQuantile(15 * runs, -2.576) / runs, upper = chiSquareQuantile(15 * runs, 2.576) / runs
  const outside = report.averageNees.filter(x => x < lower || x > upper)
  expect(report.averageNees).toHaveLength(campaign.seconds)
  expect(outside.length).toBeLessThanOrEqual(1)
  // Errors are correlated in time within a run, so the time average gets the per-checkpoint
  // bound rather than one that assumes every checkpoint is independent.
  expect(report.anees).toBeGreaterThan(lower)
  expect(report.anees).toBeLessThan(upper)
  const nisDof = 6 * report.gnssAccepted
  expect(report.averageNis).toBeGreaterThan(chiSquareQuantile(nisDof, -2.576) / report.gnssAccepted)
  expect(report.averageNis).toBeLessThan(chiSquareQuantile(nisDof, 2.576) / report.gnssAccepted)
  // A 99.9% gate should reject roughly one honest update in a thousand, not a material share.
  expect(report.gnssRejected).toBeLessThan(report.gnssAccepted * 0.004)
  // Biases and yaw become observable through the excited trajectory.
  expect(report.finalRmse.gyroBiasRadS).toBeLessThan(campaign.initialSigma.gyroBiasRadS * Math.sqrt(3) * 0.5)
  expect(report.finalRmse.accelBiasMps2).toBeLessThan(campaign.initialSigma.accelBiasMps2 * Math.sqrt(3) * 0.5)
  expect(report.finalRmse.yawRad).toBeLessThan(campaign.initialSigma.attitudeRad[2] * 0.2)
})

test('a stationary filter without a heading source reports growing yaw uncertainty instead of a heading', () => {
  const ekf = level()
  const yawSigma = [ekf.snapshot().sigma.attitudeRad[2]]
  for (let k = 1; k <= 3000; k++) {
    expect(ekf.predict(rest(k * 10000)).accepted).toBe(true)
    if (k % 20 === 0) expect(ekf.correctGnss(gnssAtOrigin).accepted).toBe(true)
    if (k % 500 === 0) yawSigma.push(ekf.snapshot().sigma.attitudeRad[2])
  }
  const snapshot = ekf.snapshot()
  expect(snapshot.headingObserved).toBe(false)
  for (let i = 1; i < yawSigma.length; i++) expect(yawSigma[i]!).toBeGreaterThan(yawSigma[i - 1]!)
  // Tilt is observable from gravity while yaw is not.
  expect(snapshot.sigma.attitudeRad[0]).toBeLessThan(0.01)
  expect(snapshot.sigma.attitudeRad[2]).toBeGreaterThan(0.2)
  expect(snapshot.physicalFlightEnabled).toBe(false)
  expect(cholesky(ekf.state().covariance, 15)).not.toBeNull()
})

test('a declared heading source bounds yaw and corrects a yaw offset through the local attitude error', () => {
  const truthYaw = 0.15
  const ekf = level()
  for (let k = 1; k <= 1000; k++) {
    ekf.predict(rest(k * 10000))
    if (k % 20 === 0) {
      ekf.correctGnss(gnssAtOrigin)
      expect(ekf.correctHeading({ yawRad: truthYaw, variance: 0.0004 }).accepted).toBe(true)
    }
  }
  const snapshot = ekf.snapshot()
  expect(snapshot.headingObserved).toBe(true)
  expect(snapshot.eulerRad[2]).toBeCloseTo(truthYaw, 2)
  expect(snapshot.sigma.attitudeRad[2]).toBeLessThan(0.01)
  // Heading residual wraps at +/- pi rather than commanding a full turn.
  const wrapped = level({ quaternionWxyz: rotationQuaternion([0, 0, Math.PI - 0.01]) })
  const result = wrapped.correctHeading({ yawRad: -Math.PI + 0.01, variance: 0.01 })
  expect(result.accepted).toBe(true)
  expect(Math.abs(wrapped.snapshot().eulerRad[2])).toBeGreaterThan(3.1)
})

test('the full-innovation gate rejects a GNSS jump without moving the state', () => {
  const ekf = level()
  for (let k = 1; k <= 200; k++) ekf.predict(rest(k * 10000))
  const before = ekf.state()
  const result = ekf.correctGnss({ ...gnssAtOrigin, positionM: [25, 0, 0] })
  expect(result).toMatchObject({ accepted: false, reason: 'innovation-gate', dof: 6 })
  if (result.accepted || result.nis === null) throw new Error('Expected a gated innovation')
  expect(result.nis).toBeGreaterThan(inertialEkfModel.gnssGate)
  expect(ekf.state()).toEqual(before)
  expect(ekf.snapshot().updates).toEqual({ gnss: 0, heading: 0, rejected: 1 })
})

test('invalid, reversed or gapped IMU input invalidates the filter until an explicit restore', () => {
  const ekf = level()
  ekf.predict(rest(10000))
  const saved = ekf.state()
  expect(ekf.predict(rest(10000 + 60000))).toEqual({ accepted: false, reason: 'imu-gap' })
  expect(ekf.snapshot()).toMatchObject({ valid: false, fault: 'imu-gap' })
  expect(ekf.predict(rest(80000))).toEqual({ accepted: false, reason: 'filter-invalid' })
  expect(ekf.correctGnss(gnssAtOrigin)).toMatchObject({ accepted: false, reason: 'filter-invalid' })
  ekf.restore(saved)
  expect(ekf.predict(rest(5000))).toEqual({ accepted: false, reason: 'imu-time-reversal' })
  ekf.restore(saved)
  expect(ekf.predict({ ...rest(20000), angularRateRadS: [Number.NaN, 0, 0] })).toEqual({ accepted: false, reason: 'invalid-imu' })
  ekf.restore(saved)
  expect(ekf.predict(rest(20000))).toEqual({ accepted: true })
  expect(ekf.correctGnss({ ...gnssAtOrigin, positionVariance: [0, 1, 1] })).toMatchObject({ accepted: false, reason: 'invalid-input' })
  expect(() => ekf.restore({ ...saved, covariance: saved.covariance.map(x => -x) })).toThrow('Invalid inertial EKF state')
  expect(() => level({ sigma: { positionM: 0, velocityMps: 1, attitudeRad: [1, 1, 1], gyroBiasRadS: 1, accelBiasMps2: 1 } })).toThrow('initial state')
  expect(() => createInertialEkf({ ...noise, gyroDensity: -1 }, saved as never)).toThrow('noise model')
})

test('the state and snapshot are copies that callers cannot mutate', () => {
  const ekf = level()
  const state = ekf.state(), snapshot = ekf.snapshot()
  state.positionM[0] = 100
  state.covariance[0] = -1
  snapshot.quaternionWxyz[0] = 0
  expect(ekf.state().positionM[0]).toBe(0)
  expect(ekf.state().covariance[0]).toBe(1)
  expect(ekf.snapshot().quaternionWxyz[0]).toBe(1)
})

test('attitude error is the local rotation vector between estimate and truth', () => {
  const estimate = rotationQuaternion([0.1, -0.2, 0.3])
  const delta: V3 = [0.01, -0.02, 0.005]
  const truth = (() => {
    const [a, b] = [estimate, rotationQuaternion(delta)]
    return [a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3], a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2], a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1], a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]] as [number, number, number, number]
  })()
  attitudeError(estimate, truth).forEach((value, i) => expect(value).toBeCloseTo(delta[i]!, 12))
  attitudeError(estimate, truth.map(x => -x) as never).forEach((value, i) => expect(value).toBeCloseTo(delta[i]!, 12))
})
