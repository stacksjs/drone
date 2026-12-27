import type { InertialEkfInitial, InertialEkfNoise, InertialGnssSample, InertialImuSample, InertialUpdateResult } from './inertial-ekf'
import { createInertialEkf, inertialEkfModel } from './inertial-ekf'

/**
 * Redundant IMUs as estimator lanes: one inertial EKF per IMU, each fed the same GNSS.
 *
 * A failing IMU drives its own lane's innovations up while healthy lanes stay consistent, so each
 * lane keeps an exponentially weighted mean of its GNSS normalized innovation squared, divided by
 * the measurement's degrees of freedom (a consistent lane averages about 1). A gated innovation
 * counts at the gate value. The primary lane switches only to a lane whose score is lower by
 * `switchMargin` and stays there for `switchHoldUpdates` updates; a lane whose prediction fails is
 * out for good.
 *
 * With two lanes a common GNSS fault raises both scores together, so the margin keeps the primary;
 * lanes separate IMU faults, not GNSS faults.
 */
export const estimatorLanePolicy = Object.freeze({
  /** Weight of the newest update in the score's moving average. */
  scoreWeight: 0.1,
  switchMargin: 2,
  switchHoldUpdates: 5,
})
export type EstimatorLanePolicy = typeof estimatorLanePolicy

export interface EstimatorLaneStatus { laneId: string, score: number, valid: boolean, gated: number }

export function createEstimatorLanes(noise: InertialEkfNoise, initial: InertialEkfInitial, laneIds: readonly string[], policy: EstimatorLanePolicy = estimatorLanePolicy) {
  if (!Array.isArray(laneIds) || laneIds.length < 2 || laneIds.some(id => typeof id !== 'string' || id.length === 0 || id.trim() !== id) || new Set(laneIds).size !== laneIds.length) throw new RangeError('Estimator lanes need at least two distinct IMUs')
  if (!policy || typeof policy !== 'object' || !Number.isFinite(policy.scoreWeight) || policy.scoreWeight <= 0 || policy.scoreWeight > 1
    || !Number.isFinite(policy.switchMargin) || policy.switchMargin < 0
    || !Number.isSafeInteger(policy.switchHoldUpdates) || policy.switchHoldUpdates < 1) {
    throw new RangeError('Invalid estimator lane policy')
  }
  const cfg: EstimatorLanePolicy = {
    scoreWeight: policy.scoreWeight,
    switchMargin: policy.switchMargin,
    switchHoldUpdates: policy.switchHoldUpdates,
  }
  const lanes = [...laneIds].map(laneId => ({ laneId, ekf: createInertialEkf(noise, initial), score: 1, valid: true, gated: 0, betterFor: 0 }))
  let primary = lanes[0]!
  const switches: { atUs: number, from: string, to: string }[] = []

  function score(lane: typeof lanes[number], result: InertialUpdateResult): boolean {
    if (!lane.ekf.snapshot().valid || (!result.accepted && result.reason === 'innovation-not-positive-definite')) {
      lane.valid = false
      return true
    }
    if (!result.accepted && result.reason === 'invalid-input') return false
    if (result.accepted && result.nis === null) return false
    const ratio = result.accepted && result.nis !== null ? result.nis / result.dof : inertialEkfModel.gnssGate
    if (!result.accepted) lane.gated++
    lane.score = (1 - cfg.scoreWeight) * lane.score + cfg.scoreWeight * ratio
    return true
  }

  function choose(atUs: number) {
    const validLanes = lanes.filter(l => l.valid).sort((a, b) => a.score - b.score)
    const best = validLanes[0]
    if (!best) return
    for (const lane of lanes) {
      lane.betterFor = lane.valid && lane !== primary && lane.score + cfg.switchMargin < primary.score
        ? lane.betterFor + 1
        : 0
    }
    const ready = validLanes.find(l => l !== primary && l.betterFor >= cfg.switchHoldUpdates)
    const chosen = !primary.valid ? best : ready
    if (chosen && chosen !== primary) {
      switches.push({ atUs, from: primary.laneId, to: chosen.laneId })
      primary = chosen
      for (const lane of lanes) lane.betterFor = 0
    }
  }

  return {
    /** One sample per lane, keyed by lane id, at the same epoch. */
    imu(samples: Readonly<Record<string, InertialImuSample>>) {
      for (const lane of lanes) {
        if (!lane.valid) continue
        const sample = Object.hasOwn(samples, lane.laneId) ? samples[lane.laneId] : undefined
        if (!sample || !lane.ekf.predict(sample).accepted) lane.valid = false
      }
      if (!primary.valid) {
        const best = lanes.filter(l => l.valid).sort((a, b) => a.score - b.score)[0]
        if (best) choose(best.ekf.state().atUs)
      }
    },
    gnss(sample: InertialGnssSample, atUs: number) {
      if (!Number.isSafeInteger(atUs) || atUs < 0) throw new RangeError('Invalid GNSS update timestamp')
      let scored = false
      for (const lane of lanes) if (lane.valid && score(lane, lane.ekf.correctGnss(sample))) scored = true
      if (scored || !primary.valid) choose(atUs)
    },
    primary: () => primary.laneId,
    valid: () => primary.valid,
    state: () => primary.ekf.state(),
    lanes: (): EstimatorLaneStatus[] => lanes.map(({ laneId, score, valid, gated }) => ({ laneId, score, valid, gated })),
    switches: () => switches.map(s => ({ ...s })),
  }
}
