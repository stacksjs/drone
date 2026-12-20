import { expect, test } from 'bun:test'
import { createInertialEkf } from '../../resources/functions/drone/estimation/inertial-ekf'
import type { InertialBarometerModel } from '../../resources/functions/drone/estimation/inertial-ekf'
import { campaign, seededNormal, simulateInertialRun } from '../fixtures/estimation/inertial-monte-carlo'

// Truth: origin 100 m above the ellipsoid, geoid 30 m above the ellipsoid, so MSL height is
// ellipsoid height minus 30. The barometer reads MSL height plus a slowly wandering pressure offset.
const origin = 100, separation = 30
const model: InertialBarometerModel = { datum: 'geoid', originEllipsoidHeightM: origin, geoidSeparationM: separation, offsetSigmaM: 5, offsetWalk: 0.02 }
const baroSigma = 0.15

function fly(seed: number, options: { barometer?: InertialBarometerModel, baroOffset?: (atUs: number) => number, onBaro?: (ekf: ReturnType<typeof createInertialEkf>, atUs: number, heightM: number) => void, seconds?: number, gnssUntilUs?: number } = {}) {
  const run = simulateInertialRun(seed, options.seconds ?? 20)
  const ekf = createInertialEkf(campaign.noise, run.initial, options.barometer ? { barometer: options.barometer } : {})
  const normal = seededNormal(seed * 31 + 7)
  let fix = 0, squared = 0, count = 0
  run.imu.forEach((sample, k) => {
    ekf.predict(sample)
    if (run.gnss[fix]?.capturedAtUs === sample.atUs) {
      const gnss = run.gnss[fix++]!.sample
      if (sample.atUs <= (options.gnssUntilUs ?? Infinity)) ekf.correctGnss(gnss)
    }
    const truth = run.truth[k]!
    if (options.barometer && k % 10 === 9) {
      const heightM = origin - truth.positionM[2] - separation + (options.baroOffset?.(sample.atUs) ?? 3) + baroSigma * normal()
      if (options.onBaro) options.onBaro(ekf, sample.atUs, heightM)
      else ekf.correctBarometer({ heightM, variance: baroSigma ** 2 })
    }
    if (k >= run.imu.length / 2) { squared += (truth.positionM[2] - ekf.state().positionM[2]) ** 2; count++ }
  })
  return { ekf, rmsDownM: Math.sqrt(squared / count) }
}

test('barometric height with a declared geoid datum holds vertical position through a GNSS outage', () => {
  for (const seed of [41, 42, 43]) {
    // GNSS stops halfway; the error is measured over that second half.
    const withBaro = fly(seed, { barometer: model, gnssUntilUs: 10_000_000 }), gnssOnly = fly(seed, { gnssUntilUs: 10_000_000 })
    expect(withBaro.rmsDownM).toBeLessThan(0.5 * gnssOnly.rmsDownM)
    // With GNSS throughout, the offset estimate sits within three sigma of the true 3 m.
    const snapshot = fly(seed, { barometer: model }).ekf.snapshot()
    expect(snapshot.barometer).toMatchObject({ datum: 'geoid', resets: 0, steps: 0, consecutiveRejections: 0 })
    expect(snapshot.barometer!.accepted).toBeGreaterThan(190)
    // The pressure offset is observable only through GNSS height; it lands within three sigma.
    expect(Math.abs(snapshot.barometer!.offsetM - 3)).toBeLessThan(3 * snapshot.barometer!.sigmaM)
    expect(snapshot.barometer!.sigmaM).toBeLessThan(1)
  }
}, 60000)

test('a barometer read against the wrong datum is gated instead of moving the vertical estimate', () => {
  // Declared as ellipsoid-referenced with a tight offset prior, while the sensor reports MSL height.
  const wrong: InertialBarometerModel = { datum: 'ellipsoid', originEllipsoidHeightM: origin, offsetSigmaM: 1, offsetWalk: 0.001 }
  const reference = fly(44)
  const { ekf } = fly(44, { barometer: wrong })
  const snapshot = ekf.snapshot()
  expect(snapshot.barometer!.accepted).toBe(0)
  expect(snapshot.barometer!.consecutiveRejections).toBe(200)
  expect(snapshot.positionM).toEqual(reference.ekf.snapshot().positionM)
  expect(() => createInertialEkf(campaign.noise, simulateInertialRun(44, 1).initial, { barometer: { ...model, geoidSeparationM: undefined } })).toThrow('barometer model')
  expect(() => createInertialEkf(campaign.noise, simulateInertialRun(44, 1).initial, { barometer: { ...wrong, geoidSeparationM: 30 } })).toThrow('barometer model')
  expect(() => createInertialEkf(campaign.noise, simulateInertialRun(44, 1).initial, { barometer: { ...model, datum: 'msl' as never } })).toThrow('barometer model')
})

test('a declared reference step keeps vertical position continuous', () => {
  const offset = (atUs: number) => atUs >= 10_000_000 ? 8 : 3
  let downBefore = 0, downAfter = 0
  const { ekf } = fly(45, { barometer: model, baroOffset: offset, onBaro(filter, atUs, heightM) {
    if (atUs >= 10_000_000 && filter.snapshot().barometer!.steps === 0) {
      downBefore = filter.state().positionM[2]
      expect(filter.declareBarometerStep(5)).toMatchObject({ accepted: true })
    }
    expect(filter.correctBarometer({ heightM, variance: baroSigma ** 2 }).accepted).toBe(true)
    if (filter.snapshot().barometer!.steps === 1 && downAfter === 0) downAfter = filter.state().positionM[2]
  } })
  const snapshot = ekf.snapshot()
  expect(snapshot.barometer).toMatchObject({ steps: 1, resets: 0, consecutiveRejections: 0 })
  expect(Math.abs(downAfter - downBefore)).toBeLessThan(0.3)
  expect(Math.abs(snapshot.barometer!.offsetM - 8)).toBeLessThan(3 * snapshot.barometer!.sigmaM + 0.5)
}, 60000)

test('an undeclared step is gated, counted and recovered only by an explicit offset reset', () => {
  const offset = (atUs: number) => atUs >= 10_000_000 ? 13 : 3
  let rejectedRun = 0, downBeforeReset = 0, downAfterReset = 0
  const { ekf } = fly(46, { barometer: model, baroOffset: offset, onBaro(filter, _atUs, heightM) {
    const result = filter.correctBarometer({ heightM, variance: baroSigma ** 2 })
    if (!result.accepted) rejectedRun = filter.snapshot().barometer!.consecutiveRejections
    if (rejectedRun === 5 && filter.snapshot().barometer!.resets === 0) {
      downBeforeReset = filter.state().positionM[2]
      expect(filter.resetBarometerOffset({ heightM, variance: baroSigma ** 2 })).toMatchObject({ accepted: true })
      downAfterReset = filter.state().positionM[2]
    }
  } })
  const snapshot = ekf.snapshot()
  expect(rejectedRun).toBe(5)
  expect(snapshot.barometer).toMatchObject({ resets: 1, consecutiveRejections: 0 })
  expect(downAfterReset).toBe(downBeforeReset)
  expect(Math.abs(snapshot.barometer!.offsetM - 13)).toBeLessThan(1)
}, 60000)

test('barometer calls without a model are refused and the state reports no offset', () => {
  const ekf = createInertialEkf(campaign.noise, simulateInertialRun(47, 1).initial)
  expect(ekf.correctBarometer({ heightM: 90, variance: 0.01 })).toMatchObject({ accepted: false, reason: 'invalid-input' })
  expect(ekf.declareBarometerStep(1)).toEqual({ accepted: false })
  expect(ekf.resetBarometerOffset({ heightM: 90, variance: 0.01 })).toEqual({ accepted: false })
  expect(ekf.state().barometerOffsetM).toBeNull()
  expect(ekf.snapshot().barometer).toBeNull()
  expect(ekf.state().covariance).toHaveLength(225)
  const withModel = createInertialEkf(campaign.noise, simulateInertialRun(47, 1).initial, { barometer: model })
  expect(withModel.state().covariance).toHaveLength(256)
  expect(() => withModel.restore({ ...withModel.state(), barometerOffsetM: null })).toThrow('Invalid inertial EKF state')
})
