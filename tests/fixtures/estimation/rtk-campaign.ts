/**
 * Seeded RTK quality campaign for the inertial EKF and the GNSS quality qualifier.
 *
 * The same truth and IMU as the inertial Monte Carlo campaign carry an RTK stream with a declared
 * episode: fixed, a float gap, a wrong-integer "fixed" solution with a constant offset, then the
 * correct fixed solution. A naive filter fuses the receiver's reported accuracy; a qualified filter
 * fuses the qualifier's variances and drops unadmitted epochs.
 */
import type { GnssFixKind, GnssQualityReport } from '../../../resources/functions/drone/estimation/gnss-quality'
import { createGnssQualityQualifier, gnssQualityPolicy, qualifiedGnssSample } from '../../../resources/functions/drone/estimation/gnss-quality'
import { createInertialEkf } from '../../../resources/functions/drone/estimation/inertial-ekf'
import { campaign, seededNormal, simulateInertialRun } from './inertial-monte-carlo'

type V3 = [number, number, number]

export const rtkCampaign = {
  seconds: 40,
  baselineM: 2000,
  /** Fix kind, receiver-reported horizontal accuracy and true horizontal noise per segment. */
  segments: [
    { untilS: 14, kind: 'rtk-fixed' as GnssFixKind, reportedM: 0.014, noiseM: 0.01, offsetM: [0, 0, 0] as V3 },
    { untilS: 20, kind: 'rtk-float' as GnssFixKind, reportedM: 0.25, noiseM: 0.12, offsetM: [0.1, -0.05, 0.1] as V3 },
    // A wrong integer set: the receiver claims a fixed solution, consistently offset.
    { untilS: 21.6, kind: 'rtk-fixed' as GnssFixKind, reportedM: 0.014, noiseM: 0.01, offsetM: [0.32, -0.21, 0.4] as V3 },
    { untilS: 40, kind: 'rtk-fixed' as GnssFixKind, reportedM: 0.014, noiseM: 0.01, offsetM: [0, 0, 0] as V3 },
  ],
}

export interface RtkCampaignReport {
  qualified: boolean
  accepted: number
  rejected: number
  notAdmitted: number
  /** Largest horizontal position error during and for 5 s after the wrong fix. */
  maxErrorAroundWrongFixM: number
  /** Largest horizontal error while the correct fixed solution is held, before the episode. */
  maxErrorFixedBeforeM: number
  finalErrorM: number
  /** Largest horizontal error divided by the filter's own horizontal sigma, in the same window. */
  maxNormalizedErrorAroundWrongFix: number
  /** Smallest horizontal sigma the filter claimed in that window. */
  minClaimedSigmaAroundWrongFixM: number
}

export function runRtkCampaign(qualified: boolean, options: { reacquisition?: 'fixed' | 'float' | 'withhold', wrongFixOffsetM?: V3, seed?: number } = {}): RtkCampaignReport {
  const seed = options.seed ?? 20261220, wrong = options.wrongFixOffsetM ?? rtkCampaign.segments[2]!.offsetM
  const run = simulateInertialRun(seed, rtkCampaign.seconds)
  const ekf = createInertialEkf(campaign.noise, run.initial), qualifier = createGnssQualityQualifier({ ...gnssQualityPolicy, reacquisition: options.reacquisition ?? gnssQualityPolicy.reacquisition }), normal = seededNormal(seed + 1)
  let fix = 0, accepted = 0, rejected = 0, notAdmitted = 0, around = 0, before = 0, final = 0, normalized = 0, claimed = Infinity
  for (let k = 1; k <= run.imu.length; k++) {
    const imu = run.imu[k - 1]!
    if (!ekf.predict(imu).accepted) throw new Error('prediction rejected')
    const truth = run.truth[k - 1]!, tS = imu.atUs / 1e6
    if (run.gnss[fix]?.capturedAtUs === imu.atUs) {
      fix++
      const segment = rtkCampaign.segments.find(s => tS <= s.untilS)!
      const offset = segment === rtkCampaign.segments[2] ? wrong : segment.offsetM
      const positionM = truth.positionM.map((x, i) => x + offset[i]! + segment.noiseM * (i === 2 ? 2 : 1) * normal()) as V3
      const velocityMps = truth.velocityMps.map(x => x + 0.03 * normal()) as V3
      const report: GnssQualityReport = { atMs: Math.round(tS * 1000), fixKind: segment.kind, satellites: 14, pdop: 1.4, horizontalAccuracyM: segment.reportedM, verticalAccuracyM: segment.reportedM * 2, speedAccuracyMps: 0.03, correctionAgeS: 1, baselineM: rtkCampaign.baselineM }
      const sample = qualified
        ? qualifiedGnssSample(positionM, velocityMps, qualifier.qualify(report))
        : { positionM, velocityMps, positionVariance: [segment.reportedM ** 2, segment.reportedM ** 2, (2 * segment.reportedM) ** 2] as V3, velocityVariance: [0.03 ** 2, 0.03 ** 2, 0.06 ** 2] as V3 }
      if (!sample) notAdmitted++
      else if (ekf.correctGnss(sample).accepted) accepted++
      else rejected++
    }
    const state = ekf.state(), error = Math.hypot(truth.positionM[0] - state.positionM[0]!, truth.positionM[1] - state.positionM[1]!)
    if (tS >= 5 && tS <= 14) before = Math.max(before, error)
    if (tS > 20 && tS <= 26.6) {
      // Horizontal sigma from the north/east position block of the 15-state covariance.
      const sigma = Math.sqrt(state.covariance[0]! + state.covariance[16]!)
      around = Math.max(around, error); normalized = Math.max(normalized, error / sigma); claimed = Math.min(claimed, sigma)
    }
    final = error
  }
  return { qualified, accepted, rejected, notAdmitted, maxErrorAroundWrongFixM: around, maxErrorFixedBeforeM: before, finalErrorM: final, maxNormalizedErrorAroundWrongFix: normalized, minClaimedSigmaAroundWrongFixM: claimed }
}

if (import.meta.main) {
  for (const wrongFixOffsetM of [[0.32, -0.21, 0.4], [0.04, -0.03, 0.05]] as V3[]) {
    console.log('naive', JSON.stringify(runRtkCampaign(false, { wrongFixOffsetM })))
    for (const reacquisition of ['fixed', 'float', 'withhold'] as const) console.log(reacquisition, JSON.stringify(runRtkCampaign(true, { reacquisition, wrongFixOffsetM })))
  }
}
