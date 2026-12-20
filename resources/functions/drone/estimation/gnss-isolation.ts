import type { SensorVector } from '../sensors/types'
import type { InertialGnssSample, InertialUpdateResult } from './inertial-ekf'

/**
 * Multi-receiver GNSS fault isolation in front of the inertial EKF.
 *
 * Each epoch every receiver is tested against the filter prior (without fusing) and against every
 * other receiver directly, by the chi-square of their position difference. Votes:
 *
 * - A receiver that fails the filter gate and disagrees with a receiver that passes it is voted
 *   faulty. After `isolateAfter` consecutive votes it is isolated, and it rejoins only after
 *   `rejoinAfter` consecutive clean epochs.
 * - Receivers that disagree with each other while no receiver can be attributed (two receivers, both
 *   passing or both failing the filter) are all withheld for the epoch: two votes cannot outvote
 *   each other. A third receiver or another reference is needed to attribute a slow drift.
 * - When every receiver fails the filter gate but they all agree with each other, the filter itself
 *   is suspect, for example an IMU fault. After `reinitializeAfter` such epochs the isolator asks
 *   the caller to reinitialize position and velocity from the receivers' consensus.
 */
export const gnssIsolationPolicy = Object.freeze({
  /** chi-square 99.9% for the three-axis position difference of two receivers. */
  pairGate: 16.266,
  isolateAfter: 3,
  rejoinAfter: 25,
  reinitializeAfter: 5,
})
export type GnssIsolationPolicy = typeof gnssIsolationPolicy

export interface GnssReceiverEpoch { receiverId: string, sample: InertialGnssSample }

export type GnssIsolationAction = 'fuse' | 'withhold' | 'reinitialize'

export interface GnssIsolationDecision {
  action: GnssIsolationAction
  /** Receivers to fuse in order, when the action is fuse. */
  fuse: GnssReceiverEpoch[]
  isolated: string[]
  /** Why the epoch did not fuse every receiver, if it did not. */
  reasons: string[]
  /** Mean of the mutually consistent receivers, for reinitialize. */
  consensus: { positionM: SensorVector, velocityMps: SensorVector } | null
}

interface ReceiverState { votes: number, clean: number, isolated: boolean }

export function createGnssFaultIsolator(receiverIds: readonly string[], policy: GnssIsolationPolicy = gnssIsolationPolicy) {
  if (receiverIds.length < 2 || new Set(receiverIds).size !== receiverIds.length) throw new RangeError('Fault isolation needs at least two distinct receivers')
  const states = new Map<string, ReceiverState>(receiverIds.map(id => [id, { votes: 0, clean: 0, isolated: false }]))
  let commonMode = 0

  function agree(a: InertialGnssSample, b: InertialGnssSample): boolean {
    let chi = 0
    for (let i = 0; i < 3; i++) chi += (a.positionM[i]! - b.positionM[i]!) ** 2 / (a.positionVariance[i]! + b.positionVariance[i]!)
    return chi <= policy.pairGate
  }

  return {
    /**
     * Decide one epoch. `test` is the filter's innovation test without fusion, such as
     * `ekf.testGnss`. Receivers absent from the epoch keep their state.
     */
    decide(epoch: readonly GnssReceiverEpoch[], test: (sample: InertialGnssSample) => InertialUpdateResult): GnssIsolationDecision {
      const known = epoch.filter(e => states.has(e.receiverId))
      const results = known.map(e => ({ ...e, passes: test(e.sample).accepted }))
      const reasons: string[] = []
      const consistentWith = (e: GnssReceiverEpoch, others: readonly GnssReceiverEpoch[]) => others.every(o => o === e || agree(e.sample, o.sample))

      // Votes are taken over every receiver present, isolated or not, so an isolated one can rejoin.
      const passing = results.filter(r => r.passes)
      for (const r of results) {
        const state = states.get(r.receiverId)!
        const outvoted = !r.passes && passing.some(p => !agree(r.sample, p.sample))
        const clean = r.passes && consistentWith(r, passing)
        state.votes = outvoted ? state.votes + 1 : 0
        state.clean = clean ? state.clean + 1 : 0
        if (!state.isolated && state.votes >= policy.isolateAfter) state.isolated = true
        else if (state.isolated && state.clean >= policy.rejoinAfter) { state.isolated = false; state.votes = 0 }
      }
      const isolated = receiverIds.filter(id => states.get(id)!.isolated)
      const active = results.filter(r => !states.get(r.receiverId)!.isolated)
      if (isolated.length) reasons.push('gnss-receiver-isolated')

      // Every active receiver fails the filter, yet they agree: the filter is the odd one out.
      if (active.length >= 2 && active.every(r => !r.passes) && active.every(r => consistentWith(r, active))) {
        commonMode++
        const mean = (pick: (s: InertialGnssSample) => SensorVector) => [0, 1, 2].map(i => active.reduce((sum, r) => sum + pick(r.sample)[i]!, 0) / active.length) as SensorVector
        const consensus = { positionM: mean(s => s.positionM), velocityMps: mean(s => s.velocityMps) }
        if (commonMode >= policy.reinitializeAfter) {
          commonMode = 0
          return { action: 'reinitialize', fuse: [], isolated, reasons: [...reasons, 'filter-inconsistent-with-receivers'], consensus }
        }
        return { action: 'withhold', fuse: [], isolated, reasons: [...reasons, 'filter-inconsistent-with-receivers'], consensus }
      }
      commonMode = 0
      const fusing = active.filter(r => r.passes)
      // Active receivers that pass the filter but disagree with each other cannot be attributed.
      if (fusing.some(r => !consistentWith(r, fusing))) return { action: 'withhold', fuse: [], isolated, reasons: [...reasons, 'gnss-receivers-disagree'], consensus: null }
      if (fusing.length < active.length) reasons.push('gnss-innovation-gate')
      return { action: fusing.length ? 'fuse' : 'withhold', fuse: fusing.map(({ receiverId, sample }) => ({ receiverId, sample })), isolated, reasons, consensus: null }
    },
    isolated: () => receiverIds.filter(id => states.get(id)!.isolated),
  }
}
