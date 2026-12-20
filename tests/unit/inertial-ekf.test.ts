import { expect, test } from 'bun:test'
import { attitudeError, cholesky, createInertialEkf, inertialEkfModel, mahalanobis, rotationQuaternion } from '../../resources/functions/drone/estimation/inertial-ekf'
import { campaign, chiSquareQuantile, runInertialMonteCarlo, simulateInertialRun } from '../fixtures/estimation/inertial-monte-carlo'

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
}, 60000)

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

const rotate = (q: number[], v: V3): V3 => {
  const [w, x, y, z] = q as [number, number, number, number]
  const t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])] as V3
  return [v[0] + w * t[0] + y * t[2] - z * t[1], v[1] + w * t[1] + z * t[0] - x * t[2], v[2] + w * t[2] + x * t[1] - y * t[0]]
}
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

test('a declared GNSS antenna lever arm keeps the filter consistent where a zero lever arm does not', () => {
  const lever: V3 = [0.45, 0.2, -0.35]
  let modeled = 0, ignored = 0, nees = 0
  const seeds = [31, 32, 33, 34, 35, 36]
  for (const seed of seeds) {
    const run = simulateInertialRun(seed, 20)
    const a = createInertialEkf(noise, run.initial), b = createInertialEkf(noise, run.initial)
    let fix = 0
    run.imu.forEach((sample, k) => {
      a.predict(sample); b.predict(sample)
      if (run.gnss[fix]?.capturedAtUs !== sample.atUs) return
      const truth = run.truth[k]!, gnss = run.gnss[fix++]!.sample
      const offset = rotate(truth.quaternionWxyz, lever), swept = rotate(truth.quaternionWxyz, cross(truth.angularRateRadS, lever))
      const antenna = { ...gnss, positionM: gnss.positionM.map((x, i) => x + offset[i]!) as V3, velocityMps: gnss.velocityMps.map((x, i) => x + swept[i]!) as V3 }
      a.correctGnss({ ...antenna, antennaBodyM: lever })
      b.correctGnss(antenna)
    })
    const truth = run.truth.at(-1)!
    const error = (state: ReturnType<typeof a.state>) => truth.positionM.map((x, i) => x - state.positionM[i]!)
    modeled += error(a.state()).reduce((sum, x) => sum + x * x, 0)
    ignored += error(b.state()).reduce((sum, x) => sum + x * x, 0)
    const state = a.state()
    const full = [...error(state), ...truth.velocityMps.map((x, i) => x - state.velocityMps[i]!), ...attitudeError(state.quaternionWxyz, truth.quaternionWxyz), ...truth.gyroBiasRadS.map((x, i) => x - state.gyroBiasRadS[i]!), ...truth.accelBiasMps2.map((x, i) => x - state.accelBiasMps2[i]!)]
    nees += mahalanobis(state.covariance, full)!
  }
  expect(Math.sqrt(ignored / seeds.length)).toBeGreaterThan(2 * Math.sqrt(modeled / seeds.length))
  // 99% upper bound for the mean of six 15-dof NEES values.
  expect(nees / seeds.length).toBeLessThan(chiSquareQuantile(15 * seeds.length, 2.576) / seeds.length)
  expect(level().correctGnss({ ...gnssAtOrigin, antennaBodyM: [20, 0, 0] })).toMatchObject({ accepted: false, reason: 'invalid-input' })
}, 60000)

const field: V3 = [0.18, 0.03, 0.42]
const tilted = (yaw: number) => {
  const half = [0.1 / 2, -0.05 / 2, yaw / 2]
  const qx = [Math.cos(half[0]!), Math.sin(half[0]!), 0, 0], qy = [Math.cos(half[1]!), 0, Math.sin(half[1]!), 0], qz = [Math.cos(half[2]!), 0, 0, Math.sin(half[2]!)]
  const mul = (a: number[], b: number[]) => [a[0]! * b[0]! - a[1]! * b[1]! - a[2]! * b[2]! - a[3]! * b[3]!, a[0]! * b[1]! + a[1]! * b[0]! + a[2]! * b[3]! - a[3]! * b[2]!, a[0]! * b[2]! - a[1]! * b[3]! + a[2]! * b[0]! + a[3]! * b[1]!, a[0]! * b[3]! + a[1]! * b[2]! - a[2]! * b[1]! + a[3]! * b[0]!]
  return mul(mul(qz, qy), qx) as [number, number, number, number]
}
const bodyField = (q: number[], scale = 1): V3 => rotate([q[0]!, -q[1]!, -q[2]!, -q[3]!], field).map(x => x * scale) as V3
const restAt = (q: number[]) => (atUs: number) => ({ atUs, angularRateRadS: [0, 0, 0] as V3, specificForceMps2: rotate([q[0]!, -q[1]!, -q[2]!, -q[3]!], [0, 0, -9.80665]) })

test('tilt-compensated magnetometer heading corrects yaw and reports heading only while fresh', () => {
  const truth = tilted(0.3), restSample = restAt(truth)
  const ekf = level({ quaternionWxyz: tilted(0.1) })
  for (let k = 1; k <= 300; k++) {
    ekf.predict(restSample(k * 10000))
    if (k % 20 === 0) ekf.correctGnss(gnssAtOrigin)
    if (k % 10 === 0) expect(ekf.correctMagnetometer({ fieldBodyGauss: bodyField(truth), sigmaGauss: 0.004, referenceNedGauss: field }).accepted).toBe(true)
  }
  let snapshot = ekf.snapshot()
  expect(snapshot.eulerRad[2]).toBeCloseTo(0.3, 2)
  expect(snapshot.eulerRad[0]).toBeCloseTo(0.1, 2)
  expect(snapshot.headingObserved).toBe(true)
  const yawSigma = snapshot.sigma.attitudeRad[2]
  // The compass stops: heading expires after one second and yaw uncertainty grows again.
  for (let k = 301; k <= 450; k++) {
    ekf.predict(restSample(k * 10000))
    if (k % 20 === 0) ekf.correctGnss(gnssAtOrigin)
  }
  snapshot = ekf.snapshot()
  expect(snapshot.headingAgeUs).toBe(1500000)
  expect(snapshot.headingObserved).toBe(false)
  expect(snapshot.sigma.attitudeRad[2]).toBeGreaterThan(yawSigma)
})

test('a disturbed magnetic field is refused without moving yaw or tilt', () => {
  const truth = tilted(0.3), ekf = level({ quaternionWxyz: tilted(0.3) })
  for (let k = 1; k <= 50; k++) ekf.predict(restAt(truth)(k * 10000))
  const before = ekf.state()
  expect(ekf.correctMagnetometer({ fieldBodyGauss: bodyField(truth, 1.3), sigmaGauss: 0.004, referenceNedGauss: field })).toMatchObject({ accepted: false, reason: 'magnetic-disturbance' })
  // Same norm, but the dip changes by about 0.3 rad (for example a nearby steel structure).
  const strength = Math.hypot(...field), dip = Math.atan2(field[2], Math.hypot(field[0], field[1])) - 0.3, east = Math.atan2(field[1], field[0])
  const dippedNed: V3 = [strength * Math.cos(dip) * Math.cos(east), strength * Math.cos(dip) * Math.sin(east), strength * Math.sin(dip)]
  const dipped = rotate([truth[0], -truth[1], -truth[2], -truth[3]], dippedNed)
  expect(Math.hypot(...dipped)).toBeCloseTo(strength, 12)
  expect(ekf.correctMagnetometer({ fieldBodyGauss: dipped, sigmaGauss: 0.004, referenceNedGauss: field })).toMatchObject({ accepted: false, reason: 'magnetic-disturbance' })
  // The same rotated dip is accepted once it stays inside the 0.17 rad inclination tolerance.
  const slight = rotate([truth[0], -truth[1], -truth[2], -truth[3]], [strength * Math.cos(dip + 0.2) * Math.cos(east), strength * Math.cos(dip + 0.2) * Math.sin(east), strength * Math.sin(dip + 0.2)])
  const probe = createInertialEkf(noise, { ...ekf.state(), sigma: { positionM: 1, velocityMps: 0.2, attitudeRad: [0.02, 0.02, 0.2], gyroBiasRadS: 0.003, accelBiasMps2: 0.05 } })
  expect(probe.correctMagnetometer({ fieldBodyGauss: slight, sigmaGauss: 0.004, referenceNedGauss: field }).accepted).toBe(true)
  expect(ekf.correctMagnetometer({ fieldBodyGauss: bodyField(truth), sigmaGauss: 0.004, referenceNedGauss: [0.01, 0.01, 0.5] })).toMatchObject({ accepted: false, reason: 'invalid-input' })
  expect(ekf.state()).toEqual(before)
  expect(ekf.snapshot().headingObserved).toBe(false)
})

test('consistent heading rejections are counted and an explicit yaw reset recovers without a silent jump', () => {
  const truth = tilted(2), restSample = restAt(truth)
  // A confidently wrong yaw: the 2 rad truth sits far outside the 0.01 rad sigma.
  const ekf = level({ quaternionWxyz: tilted(0), sigma: { positionM: 1, velocityMps: 0.2, attitudeRad: [0.02, 0.02, 0.01], gyroBiasRadS: 0.003, accelBiasMps2: 0.05 } })
  for (let k = 1; k <= 50; k++) {
    ekf.predict(restSample(k * 10000))
    if (k % 10 === 0) expect(ekf.correctMagnetometer({ fieldBodyGauss: bodyField(truth), sigmaGauss: 0.004, referenceNedGauss: field })).toMatchObject({ accepted: false, reason: 'innovation-gate' })
  }
  const before = ekf.snapshot()
  expect(before.consecutiveHeadingRejections).toBe(5)
  expect(before.eulerRad[2]).toBeCloseTo(0, 2)
  const reset = ekf.resetYaw({ yawRad: 2, variance: 0.0025 })
  expect(reset).toMatchObject({ accepted: true })
  if (!reset.accepted) throw new Error('Expected a yaw reset')
  expect(reset.deltaRad).toBeCloseTo(2, 2)
  const after = ekf.snapshot()
  expect(after.yawResets).toBe(1)
  expect(after.consecutiveHeadingRejections).toBe(0)
  expect(after.eulerRad[2]).toBeCloseTo(2, 6)
  expect(after.eulerRad[0]).toBeCloseTo(before.eulerRad[0], 6)
  expect(after.eulerRad[1]).toBeCloseTo(before.eulerRad[1], 6)
  expect(after.positionM).toEqual(before.positionM)
  expect(after.sigma.attitudeRad[0]).toBeCloseTo(before.sigma.attitudeRad[0], 3)
  expect(cholesky(ekf.state().covariance, 15)).not.toBeNull()
  for (let k = 51; k <= 100; k++) {
    ekf.predict(restSample(k * 10000))
    if (k % 10 === 0) expect(ekf.correctMagnetometer({ fieldBodyGauss: bodyField(truth), sigmaGauss: 0.004, referenceNedGauss: field }).accepted).toBe(true)
  }
  expect(ekf.snapshot().eulerRad[2]).toBeCloseTo(2, 2)
  expect(ekf.resetYaw({ yawRad: Number.NaN, variance: 1 })).toEqual({ accepted: false, reason: 'invalid-input' })
})
