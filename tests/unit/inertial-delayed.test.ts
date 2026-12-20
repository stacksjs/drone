import { expect, test } from 'bun:test'
import { createDelayedInertialFusion } from '../../resources/functions/drone/estimation/inertial-delayed'
import { createInertialEkf } from '../../resources/functions/drone/estimation/inertial-ekf'
import { campaign, simulateInertialRun } from '../fixtures/estimation/inertial-monte-carlo'

const seconds = 12
const close = (a: number[], b: number[], digits = 9) => a.forEach((value, i) => expect(value).toBeCloseTo(b[i]!, digits))

/** Reference: an ordinary filter fusing every GNSS sample at its true capture epoch. */
function onTime(seed: number) {
  const run = simulateInertialRun(seed, seconds)
  const ekf = createInertialEkf(campaign.noise, run.initial)
  let fix = 0
  for (const sample of run.imu) {
    ekf.predict(sample)
    if (run.gnss[fix]?.capturedAtUs === sample.atUs) ekf.correctGnss(run.gnss[fix++]!.sample)
  }
  return { run, state: ekf.state() }
}

test('a GNSS fix arriving 300 ms late reproduces the on-time filter state exactly', () => {
  const { run, state: reference } = onTime(11)
  const ekf = createInertialEkf(campaign.noise, run.initial)
  const fusion = createDelayedInertialFusion(ekf)
  const delayUs = 300000
  let next = 0, replayed = 0
  for (const sample of run.imu) {
    expect(fusion.imu(sample).accepted).toBe(true)
    while (run.gnss[next] && run.gnss[next]!.capturedAtUs + delayUs <= sample.atUs) {
      const fix = run.gnss[next++]!
      const result = fusion.gnss(fix.sample, fix.capturedAtUs)
      expect(result).toMatchObject({ epochUs: fix.capturedAtUs, delayUs })
      replayed += result.replayedSamples
    }
  }
  // 30 samples replayed per late fix.
  expect(replayed).toBe(30 * next)
  // Fixes still in flight when the IMU stream ends are delivered last.
  for (const fix of run.gnss.slice(next)) fusion.gnss(fix.sample, fix.capturedAtUs)
  const state = ekf.state()
  close(state.positionM, reference.positionM)
  close(state.velocityMps, reference.velocityMps)
  close(state.quaternionWxyz, reference.quaternionWxyz)
  close(state.gyroBiasRadS, reference.gyroBiasRadS)
  close(state.covariance, reference.covariance)
  expect(fusion.status()).toMatchObject({ valid: true, retainedSamples: 256 })
})

test('fixes delivered out of sequence are fused in capture order', () => {
  const { run, state: reference } = onTime(12)
  const ekf = createInertialEkf(campaign.noise, run.initial)
  const fusion = createDelayedInertialFusion(ekf)
  let next = 0
  for (const sample of run.imu) {
    fusion.imu(sample)
    // Deliver fixes in pairs, newest first, 250 ms after the later capture.
    const pair = run.gnss.slice(next, next + 2)
    if (pair.length === 2 && pair[1]!.capturedAtUs + 250000 === sample.atUs) {
      expect(fusion.gnss(pair[1]!.sample, pair[1]!.capturedAtUs).accepted).toBe(true)
      expect(fusion.gnss(pair[0]!.sample, pair[0]!.capturedAtUs).accepted).toBe(true)
      next += 2
    }
  }
  // Fixes left undelivered at the end are fused now, still in reverse order.
  for (const fix of run.gnss.slice(next).reverse()) fusion.gnss(fix.sample, fix.capturedAtUs)
  const state = ekf.state()
  close(state.positionM, reference.positionM)
  close(state.quaternionWxyz, reference.quaternionWxyz)
  close(state.accelBiasMps2, reference.accelBiasMps2)
  close(state.covariance, reference.covariance)
})

test('fusing a delayed fix at arrival time instead of its capture epoch is measurably worse', () => {
  const delayUs = 400000
  let compensated = 0, naive = 0
  for (const seed of [21, 22, 23, 24]) {
    const run = simulateInertialRun(seed, seconds)
    const a = createInertialEkf(campaign.noise, run.initial), fusion = createDelayedInertialFusion(a)
    const b = createInertialEkf(campaign.noise, run.initial)
    let next = 0
    run.imu.forEach((sample, k) => {
      fusion.imu(sample)
      b.predict(sample)
      while (run.gnss[next] && run.gnss[next]!.capturedAtUs + delayUs <= sample.atUs) {
        const fix = run.gnss[next++]!
        fusion.gnss(fix.sample, fix.capturedAtUs)
        b.correctGnss(fix.sample)
      }
      if (k >= 200) {
        const truth = run.truth[k]!.positionM
        compensated += truth.reduce((sum, x, i) => sum + (x - a.state().positionM[i]!) ** 2, 0)
        naive += truth.reduce((sum, x, i) => sum + (x - b.state().positionM[i]!) ** 2, 0)
      }
    })
  }
  expect(Math.sqrt(naive)).toBeGreaterThan(2 * Math.sqrt(compensated))
}, 60000)

test('measurements outside the retained history, in the future or between samples are refused', () => {
  const run = simulateInertialRun(13, 2)
  const ekf = createInertialEkf(campaign.noise, run.initial)
  const fusion = createDelayedInertialFusion(ekf, { historySamples: 20, epochToleranceUs: 1000 })
  for (const sample of run.imu.slice(0, 60)) fusion.imu(sample)
  const before = ekf.state(), sample = run.gnss[0]!.sample
  expect(fusion.status()).toMatchObject({ retainedSamples: 20, oldestEpochUs: 410000, newestEpochUs: 600000 })
  expect(fusion.gnss(sample, 200000)).toMatchObject({ accepted: false, reason: 'older-than-history', delayUs: 400000 })
  expect(fusion.gnss(sample, 650000)).toMatchObject({ accepted: false, reason: 'future-measurement' })
  expect(fusion.gnss(sample, 505000)).toMatchObject({ accepted: false, reason: 'epoch-unaligned' })
  expect(fusion.gnss(sample, Number.NaN)).toMatchObject({ accepted: false, reason: 'invalid-capture-time' })
  expect(ekf.state()).toEqual(before)
  expect(fusion.status().retainedMeasurements).toBe(0)
  expect(() => createDelayedInertialFusion(ekf, { historySamples: 1 })).toThrow('history length')
  expect(() => createDelayedInertialFusion(ekf, { epochToleranceUs: -1 })).toThrow('epoch tolerance')
})

test('a gated late fix is dropped from history while later fixes are replayed unchanged', () => {
  const { run, state: reference } = onTime(14)
  const ekf = createInertialEkf(campaign.noise, run.initial)
  const fusion = createDelayedInertialFusion(ekf)
  let next = 0
  for (const sample of run.imu) {
    fusion.imu(sample)
    while (run.gnss[next] && run.gnss[next]!.capturedAtUs + 100000 <= sample.atUs) {
      const fix = run.gnss[next++]!
      fusion.gnss(fix.sample, fix.capturedAtUs)
      if (next === 30) {
        // A wild fix captured earlier than the last fused one is gated and leaves no trace.
        const wild = { ...fix.sample, positionM: fix.sample.positionM.map(x => x + 40) as [number, number, number] }
        expect(fusion.gnss(wild, fix.capturedAtUs - 100000)).toMatchObject({ accepted: false, reason: 'innovation-gate' })
      }
    }
  }
  for (const fix of run.gnss.slice(next)) fusion.gnss(fix.sample, fix.capturedAtUs)
  close(ekf.state().positionM, reference.positionM)
  close(ekf.state().covariance, reference.covariance)
})

test('an IMU gap invalidates delayed fusion instead of replaying across it', () => {
  const run = simulateInertialRun(15, 1)
  const ekf = createInertialEkf(campaign.noise, run.initial)
  const fusion = createDelayedInertialFusion(ekf)
  fusion.imu(run.imu[0]!)
  expect(fusion.imu({ ...run.imu[1]!, atUs: run.imu[0]!.atUs + 80000 })).toEqual({ accepted: false, reason: 'imu-gap' })
  expect(fusion.gnss(run.gnss[0]!.sample, run.imu[0]!.atUs)).toMatchObject({ accepted: false, reason: 'filter-invalid' })
  expect(fusion.status().valid).toBe(false)
})
