import type { InertialGnssSample, InertialUpdateResult } from '../../resources/functions/drone/estimation/inertial-ekf'
import { describe, expect, test } from 'bun:test'
import { createGnssFaultIsolator } from '../../resources/functions/drone/estimation/gnss-isolation'
import { createInertialEkf } from '../../resources/functions/drone/estimation/inertial-ekf'
import { runGnssIsolationCampaign } from '../fixtures/estimation/gnss-isolation-campaign'
import { campaign, simulateInertialRun } from '../fixtures/estimation/inertial-monte-carlo'

const sample = (north: number): InertialGnssSample => ({ positionM: [north, 0, 0], velocityMps: [0, 0, 0], positionVariance: [0.36, 0.36, 1.44], velocityVariance: [0.01, 0.01, 0.02] })
/** A stand-in filter test that passes samples within 2 m of the origin. */
const near = (s: InertialGnssSample): InertialUpdateResult => Math.abs(s.positionM[0]!) < 2 ? { accepted: true, nis: 1, dof: 6 } : { accepted: false, reason: 'innovation-gate', nis: 50, dof: 6 }
const far = (): InertialUpdateResult => ({ accepted: false, reason: 'innovation-gate', nis: 50, dof: 6 })

describe('GNSS fault isolation', () => {
  test('the filter innovation test changes no state and matches the update it predicts', () => {
    const run = simulateInertialRun(7, 2)
    const ekf = createInertialEkf(campaign.noise, run.initial)
    for (const imu of run.imu.slice(0, 20)) ekf.predict(imu)
    const fix = run.gnss[0]!.sample, before = ekf.state()
    const tested = ekf.testGnss(fix)
    expect(ekf.state()).toEqual(before)
    expect(ekf.testGnss({ ...fix, positionM: [fix.positionM[0] + 50, fix.positionM[1], fix.positionM[2]] }).accepted).toBe(false)
    expect(ekf.state()).toEqual(before)
    expect(ekf.correctGnss(fix)).toEqual(tested)
  })

  test('isolates a receiver outvoted by the filter and another receiver, then lets it rejoin', () => {
    expect(() => createGnssFaultIsolator(['a'])).toThrow('at least two distinct receivers')
    expect(() => createGnssFaultIsolator(['a', 'a'])).toThrow('at least two distinct receivers')
    const isolator = createGnssFaultIsolator(['a', 'b'])
    const jumped = () => isolator.decide([{ receiverId: 'a', sample: sample(0) }, { receiverId: 'b', sample: sample(6) }], near)
    expect([jumped().isolated, jumped().isolated]).toEqual([[], []])
    const third = jumped()
    expect(third.isolated).toEqual(['b'])
    expect(third.fuse.map(e => e.receiverId)).toEqual(['a'])
    // Healthy again: still isolated until 25 clean epochs pass.
    for (let i = 0; i < 24; i++) expect(isolator.decide([{ receiverId: 'a', sample: sample(0) }, { receiverId: 'b', sample: sample(0.1) }], near).fuse.map(e => e.receiverId)).toEqual(['a'])
    expect(isolator.decide([{ receiverId: 'a', sample: sample(0) }, { receiverId: 'b', sample: sample(0.1) }], near).fuse.map(e => e.receiverId)).toEqual(['a', 'b'])
  })

  test('withholds receivers that disagree without attribution and flags a common-mode filter fault', () => {
    const isolator = createGnssFaultIsolator(['a', 'b'])
    // Both pass the filter but disagree with each other: neither can be blamed.
    const split = isolator.decide([{ receiverId: 'a', sample: sample(-1.9) }, { receiverId: 'b', sample: sample(1.9) }], near)
    expect([split.action, split.reasons]).toEqual(['withhold', ['gnss-receivers-disagree']])
    // Both agree with each other but contradict the filter: withhold, then reinitialize on the fifth.
    const agreeing = [{ receiverId: 'a', sample: sample(30) }, { receiverId: 'b', sample: sample(30.4) }]
    for (let i = 0; i < 4; i++) expect(isolator.decide(agreeing, far).action).toBe('withhold')
    const reset = isolator.decide(agreeing, far)
    expect(reset.action).toBe('reinitialize')
    expect(reset.consensus!.positionM[0]).toBeCloseTo(30.2, 9)
    expect(reset.reasons).toEqual(['filter-inconsistent-with-receivers'])
    expect(isolator.isolated()).toEqual([])
  })

  test('two agreeing receivers outvote a third that the filter gate still lets through', () => {
    const wide = (): InertialUpdateResult => ({ accepted: true, nis: 1, dof: 6 }), isolator = createGnssFaultIsolator(['a', 'b', 'c'])
    const epoch = (a: number, b: number, c: number) => isolator.decide([{ receiverId: 'a', sample: sample(a) }, { receiverId: 'b', sample: sample(b) }, { receiverId: 'c', sample: sample(c) }], wide)
    const first = epoch(0, 8, 0.2)
    expect([first.action, first.fuse.map(e => e.receiverId), first.isolated, first.reasons]).toEqual(['fuse', ['a', 'c'], [], ['gnss-receiver-outvoted']])
    epoch(0, 8, 0.2)
    expect(epoch(0, 8, 0.2).isolated).toEqual(['b'])
    // A chain has no majority that agrees with itself and is contradicted as a whole.
    const chain = createGnssFaultIsolator(['a', 'b', 'c']).decide([{ receiverId: 'a', sample: sample(0) }, { receiverId: 'b', sample: sample(3) }, { receiverId: 'c', sample: sample(6) }], wide)
    expect([chain.action, chain.reasons]).toEqual(['withhold', ['gnss-receivers-disagree']])
  })

  test('the campaign recovers from an IMU fault that locks out the plain filter', () => {
    const naive = runGnssIsolationCampaign('imu-step', 'naive'), isolated = runGnssIsolationCampaign('imu-step', 'isolated')
    expect(naive.maxErrorAfterFaultM).toBeGreaterThan(100)
    expect(isolated.reinitializations).toBeGreaterThan(0)
    expect(isolated.maxErrorAfterFaultM).toBeLessThan(1.5)
    expect(isolated.finalErrorM).toBeLessThan(0.3)
  })

  test('the campaign isolates a jump quickly and raises no fault without one', () => {
    const jump = runGnssIsolationCampaign('jump', 'isolated')
    expect(jump.isolatedAfterS).toBeLessThan(1)
    expect(jump.fusedFromFaulted).toBe(0)
    expect(jump.isolatedAtEnd).toEqual(['b'])
    const clean = runGnssIsolationCampaign('none', 'isolated')
    expect([clean.reinitializations, clean.isolatedAtEnd, clean.isolatedAfterS]).toEqual([0, [], null])
    expect(clean.withheldEpochs).toBeLessThan(3)
  })
})
