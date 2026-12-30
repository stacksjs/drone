import type { SensorVector } from '../sensors/types'
import type { Quaternion } from './frames'
import { rotateBodyToNed } from './frames'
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
 * - With three or more passing receivers, a strict majority that agrees with itself outvotes every
 *   receiver that disagrees with all of it. The majority is fused, so the filter cannot starve
 *   while a wide covariance still lets the faulty receiver through its gate.
 * - When every receiver fails the filter gate but they all agree with each other, the filter itself
 *   is suspect, for example an IMU fault. After `reinitializeAfter` such epochs the isolator asks
 *   the caller to reinitialize position and velocity from the receivers' consensus.
 */
export interface GnssIsolationPolicy {
  readonly pairGate: number
  readonly isolateAfter: number
  readonly rejoinAfter: number
  readonly reinitializeAfter: number
}

export const gnssIsolationPolicy: GnssIsolationPolicy = Object.freeze({
  /** chi-square 99.9% for the three-axis position difference of two receivers. */
  pairGate: 16.266,
  isolateAfter: 3,
  rejoinAfter: 25,
  reinitializeAfter: 5,
})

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

/**
 * Receivers that disagree with every member of a strict majority whose members all agree. Empty when no
 * such majority exists or when someone outside it agrees with part of it, because blame is then unclear.
 */
function outvotedByMajority<T>(voters: readonly T[], agree: (a: T, b: T) => boolean): T[] {
  for (const first of voters) {
    const majority = voters.filter(other => other === first || agree(first, other)), outside = voters.filter(other => !majority.includes(other))
    if (majority.length < 2 || majority.length * 2 <= voters.length) continue
    if (majority.every((a, i) => majority.slice(i + 1).every(b => agree(a, b))) && outside.every(a => majority.every(b => !agree(a, b)))) return outside
  }
  return []
}

export function createGnssFaultIsolator(receiverIds: readonly string[], policy: GnssIsolationPolicy = gnssIsolationPolicy) {
  if (receiverIds.length < 2 || new Set(receiverIds).size !== receiverIds.length) throw new RangeError('Fault isolation needs at least two distinct receivers')
  if (!policy || typeof policy !== 'object'
    || !Number.isFinite(policy.pairGate) || !(policy.pairGate > 0)
    || !Number.isSafeInteger(policy.isolateAfter) || policy.isolateAfter < 1
    || !Number.isSafeInteger(policy.rejoinAfter) || policy.rejoinAfter < 1
    || !Number.isSafeInteger(policy.reinitializeAfter) || policy.reinitializeAfter < 1) {
    throw new RangeError('Invalid GNSS isolation policy')
  }
  const ids = [...receiverIds]
  const cfg: GnssIsolationPolicy = {
    pairGate: policy.pairGate,
    isolateAfter: policy.isolateAfter,
    rejoinAfter: policy.rejoinAfter,
    reinitializeAfter: policy.reinitializeAfter,
  }
  const states = new Map<string, ReceiverState>(ids.map(id => [id, { votes: 0, clean: 0, isolated: false }]))
  let commonMode = 0

  function validateQuaternion(quaternionWxyz?: readonly [number, number, number, number]): Quaternion | undefined {
    if (quaternionWxyz === undefined) return undefined
    if (!Array.isArray(quaternionWxyz) || quaternionWxyz.length !== 4 || !quaternionWxyz.every(Number.isFinite) || Math.abs(Math.hypot(...quaternionWxyz) - 1) > 1e-6) {
      throw new RangeError('Invalid attitude quaternionWxyz for GNSS lever-arm transformation')
    }
    return [quaternionWxyz[0], quaternionWxyz[1], quaternionWxyz[2], quaternionWxyz[3]]
  }

  function imuPosition(sample: InertialGnssSample, quaternionWxyz?: Quaternion): SensorVector {
    const lever = sample.antennaBodyM
    if (!lever || (lever[0] === 0 && lever[1] === 0 && lever[2] === 0)) return sample.positionM
    if (!quaternionWxyz) throw new TypeError('Attitude quaternionWxyz is required when GNSS receiver declares a non-zero antennaBodyM lever arm')
    if (!lever.every(Number.isFinite)) return [Number.NaN, Number.NaN, Number.NaN]
    const rotated = rotateBodyToNed(quaternionWxyz, lever)
    return [sample.positionM[0]! - rotated[0], sample.positionM[1]! - rotated[1], sample.positionM[2]! - rotated[2]]
  }

  function imuVelocity(sample: InertialGnssSample, quaternionWxyz?: Quaternion, angularRateRadS?: SensorVector): SensorVector {
    const lever = sample.antennaBodyM
    if (!lever || (lever[0] === 0 && lever[1] === 0 && lever[2] === 0)) return sample.velocityMps
    if (!quaternionWxyz) throw new TypeError('Attitude quaternionWxyz is required when GNSS receiver declares a non-zero antennaBodyM lever arm')
    if (!angularRateRadS) throw new TypeError('Body angularRateRadS is required when GNSS receiver declares a non-zero antennaBodyM lever arm')
    if (!lever.every(Number.isFinite) || !angularRateRadS.every(Number.isFinite)) return [Number.NaN, Number.NaN, Number.NaN]
    const cross: SensorVector = [
      angularRateRadS[1]! * lever[2]! - angularRateRadS[2]! * lever[1]!,
      angularRateRadS[2]! * lever[0]! - angularRateRadS[0]! * lever[2]!,
      angularRateRadS[0]! * lever[1]! - angularRateRadS[1]! * lever[0]!,
    ]
    const rotated = rotateBodyToNed(quaternionWxyz, cross)
    return [sample.velocityMps[0]! - rotated[0], sample.velocityMps[1]! - rotated[1], sample.velocityMps[2]! - rotated[2]]
  }

  function agree(a: InertialGnssSample, b: InertialGnssSample, quaternionWxyz?: Quaternion, angularRateRadS?: SensorVector): boolean {
    if (!a.velocityMps.every(Number.isFinite) || !b.velocityMps.every(Number.isFinite)) return false
    const pa = imuPosition(a, quaternionWxyz), pb = imuPosition(b, quaternionWxyz)
    const vaVec = imuVelocity(a, quaternionWxyz, angularRateRadS), vbVec = imuVelocity(b, quaternionWxyz, angularRateRadS)
    let posChi = 0, velChi = 0
    for (let i = 0; i < 3; i++) {
      const pva = a.positionVariance[i]!, pvb = b.positionVariance[i]!
      const da = pa[i]!, db = pb[i]!
      if (!(pva > 0 && pvb > 0) || !Number.isFinite(pva) || !Number.isFinite(pvb) || !Number.isFinite(da) || !Number.isFinite(db)) return false
      posChi += (da - db) ** 2 / (pva + pvb)
      const vva = a.velocityVariance[i]!, vvb = b.velocityVariance[i]!
      const wa = vaVec[i]!, wb = vbVec[i]!
      if (!(vva > 0 && vvb > 0) || !Number.isFinite(vva) || !Number.isFinite(vvb) || !Number.isFinite(wa) || !Number.isFinite(wb)) return false
      velChi += (wa - wb) ** 2 / (vva + vvb)
    }
    return Number.isFinite(posChi) && posChi <= cfg.pairGate && Number.isFinite(velChi) && velChi <= cfg.pairGate
  }

  function weightedMean(
    entries: readonly { sample: InertialGnssSample }[],
    pick: (s: InertialGnssSample) => SensorVector,
    variance: (s: InertialGnssSample) => SensorVector,
  ): SensorVector {
    const out: SensorVector = [0, 0, 0]
    for (let i = 0; i < 3; i++) {
      let weightedSum = 0, totalWeight = 0
      for (const r of entries) {
        const v = variance(r.sample)[i]!
        if (!Number.isFinite(v) || !(v > 0)) return [Number.NaN, Number.NaN, Number.NaN]
        const w = 1 / v
        weightedSum += w * pick(r.sample)[i]!
        totalWeight += w
      }
      out[i] = totalWeight > 0 ? weightedSum / totalWeight : Number.NaN
    }
    return out
  }

  return {
    /**
     * Decide one epoch. `test` is the filter's innovation test without fusion, such as
     * `ekf.testGnss`. Receivers absent from the epoch keep their state.
     */
    decide(epoch: readonly GnssReceiverEpoch[], test: (sample: InertialGnssSample) => InertialUpdateResult, options?: { quaternionWxyz?: readonly [number, number, number, number], angularRateRadS?: SensorVector }): GnssIsolationDecision {
      const seen = new Set<string>()
      const known: GnssReceiverEpoch[] = []
      for (const e of epoch) {
        if (!states.has(e.receiverId)) continue
        if (seen.has(e.receiverId)) throw new RangeError(`Duplicate GNSS receiver ${e.receiverId} in epoch`)
        seen.add(e.receiverId)
        known.push(e)
      }
      const q = validateQuaternion(options?.quaternionWxyz)
      const omega = options?.angularRateRadS
      if (omega !== undefined && (!Array.isArray(omega) || omega.length !== 3 || !omega.every(Number.isFinite))) {
        throw new RangeError('Invalid angularRateRadS for GNSS lever-arm velocity correction')
      }
      const results = known.map(e => ({ ...e, passes: test(e.sample).accepted }))
      const reasons: string[] = []
      const consistentWith = (e: GnssReceiverEpoch, others: readonly GnssReceiverEpoch[]) => others.every(o => o === e || agree(e.sample, o.sample, q, omega))

      // Only active (non-isolated) passing receivers may vote. Falling back to isolated
      // receivers would allow an isolated spoofing receiver to outvote healthy receivers.
      const voters = results.filter(r => r.passes && !states.get(r.receiverId)!.isolated)
      const votersConsistent = voters.length > 0 && voters.every(v => consistentWith(v, voters))
      const minority = votersConsistent ? [] : outvotedByMajority(voters, (a, b) => agree(a.sample, b.sample, q, omega))
      for (const r of results) {
        const state = states.get(r.receiverId)!
        const outvoted = minority.includes(r) || votersConsistent && !r.passes && voters.some(p => !agree(r.sample, p.sample, q, omega))
        const clean = r.passes && (!state.isolated || votersConsistent) && consistentWith(r, voters)
        state.votes = outvoted ? state.votes + 1 : 0
        state.clean = clean ? state.clean + 1 : 0
        if (!state.isolated && state.votes >= cfg.isolateAfter) state.isolated = true
        else if (state.isolated && state.clean >= cfg.rejoinAfter) { state.isolated = false; state.votes = 0 }
      }
      const isolated = ids.filter(id => states.get(id)!.isolated)
      const active = results.filter(r => !states.get(r.receiverId)!.isolated)
      if (isolated.length) reasons.push('gnss-receiver-isolated')

      // Every active receiver fails the filter, yet they agree: the filter is the odd one out.
      if (active.length >= 2 && active.every(r => !r.passes) && active.every(r => consistentWith(r, active))) {
        const consensus = {
          positionM: weightedMean(active, s => imuPosition(s, q), s => s.positionVariance),
          velocityMps: weightedMean(active, s => imuVelocity(s, q, omega), s => s.velocityVariance),
        }
        if (!consensus.positionM.every(Number.isFinite) || !consensus.velocityMps.every(Number.isFinite)) {
          commonMode = 0
          return { action: 'withhold', fuse: [], isolated, reasons: [...reasons, 'gnss-consensus-nonfinite'], consensus: null }
        }
        commonMode++
        if (commonMode >= cfg.reinitializeAfter) {
          commonMode = 0
          return { action: 'reinitialize', fuse: [], isolated, reasons: [...reasons, 'filter-inconsistent-with-receivers'], consensus }
        }
        return { action: 'withhold', fuse: [], isolated, reasons: [...reasons, 'filter-inconsistent-with-receivers'], consensus }
      }
      commonMode = 0
      const fusing = active.filter(r => r.passes && !minority.includes(r))
      // Active receivers that pass the filter but disagree with each other cannot be attributed.
      if (fusing.some(r => !consistentWith(r, fusing))) return { action: 'withhold', fuse: [], isolated, reasons: [...reasons, 'gnss-receivers-disagree'], consensus: null }
      if (active.some(r => minority.includes(r))) reasons.push('gnss-receiver-outvoted')
      if (active.some(r => !r.passes)) reasons.push('gnss-innovation-gate')
      return { action: fusing.length ? 'fuse' : 'withhold', fuse: fusing.map(({ receiverId, sample }) => ({ receiverId, sample })), isolated, reasons, consensus: null }
    },
    isolated: () => ids.filter(id => states.get(id)!.isolated),
  }
}
