import { describe, expect, test } from 'bun:test'
import { createEstimatorLanes } from '../../resources/functions/drone/estimation/estimator-lanes'
import { campaign, simulateInertialRun } from '../fixtures/estimation/inertial-monte-carlo'
import { runImuLaneCampaign } from '../fixtures/estimation/imu-lanes-campaign'

describe('redundant IMU estimator lanes', () => {
  test('needs distinct lanes and drops a lane whose prediction fails', () => {
    const run = simulateInertialRun(3, 1)
    expect(() => createEstimatorLanes(campaign.noise, run.initial, ['a'])).toThrow('at least two distinct IMUs')
    expect(() => createEstimatorLanes(campaign.noise, run.initial, ['a', 'a'])).toThrow('at least two distinct IMUs')
    const lanes = createEstimatorLanes(campaign.noise, run.initial, ['a', 'b'])
    lanes.imu({ a: run.imu[0]!, b: run.imu[0]! })
    // Lane a receives a time-reversed sample and is invalidated; b becomes primary at once.
    lanes.imu({ a: run.imu[0]!, b: run.imu[1]! })
    expect(lanes.primary()).toBe('b')
    expect(lanes.lanes().map(l => l.valid)).toEqual([false, true])
    expect(lanes.switches()).toEqual([{ atUs: run.imu[0]!.atUs, from: 'a', to: 'b' }])
  })

  test('switches away from a failing IMU that locks out a single filter', () => {
    for (const scenario of ['accel-step', 'gyro-frozen', 'gyro-bias-step'] as const) {
      const single = runImuLaneCampaign(scenario, 'single'), lanes = runImuLaneCampaign(scenario, 'lanes')
      expect(single.maxHorizontalErrorAfterFaultM).toBeGreaterThan(100)
      expect([lanes.primary, lanes.switches]).toEqual(['a', 1])
      expect(lanes.switchedAfterS!).toBeLessThan(5)
      expect(lanes.maxHorizontalErrorAfterFaultM).toBeLessThan(2)
      expect(lanes.finalHorizontalErrorM).toBeLessThan(0.3)
    }
  })

  test('does not switch without a fault', () => {
    for (const seed of [41, 42, 43]) expect(runImuLaneCampaign('none', 'lanes', seed).switches).toBe(0)
  })
})
