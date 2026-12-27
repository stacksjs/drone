import type { SensorVector } from '../sensors/types'
import type { InertialGnssSample } from './inertial-ekf'

/**
 * Receiver-reported GNSS quality to admitted measurement variance, before fusion.
 *
 * Reported accuracies are taken as lower bounds, never trusted below a floor for the fix kind:
 * RTK fixed gets 1 cm plus 1 ppm of the baseline, RTK float 0.2 m, DGNSS 0.5 m and a single fix 2 m.
 * Corrections older than the policy limit downgrade the fix, and an RTK baseline beyond its limit is
 * treated as float. A fixed solution that has not yet held for `fixedHoldMs` after any other state
 * is withheld by default. The seeded RTK campaign showed why: a small wrong-integer offset passes
 * the EKF gate at fixed precision and leaves the filter overconfident, while float precision lets a
 * large one past the gate that fixed precision would have rejected. Withholding stays consistent
 * with the filter's own uncertainty in both cases, at the cost of a short dead-reckoning gap.
 *
 * Policy values are declared defaults; a receiver's own specification and a site's measured
 * performance should replace them.
 */
export type GnssFixKind = 'none' | 'single' | 'dgnss' | 'rtk-float' | 'rtk-fixed'
export type GnssReacquisition = 'fixed' | 'float' | 'withhold'

export interface GnssQualityReport {
  atMs: number
  fixKind: GnssFixKind
  satellites: number
  pdop: number
  /** Receiver one-sigma estimates. */
  horizontalAccuracyM: number
  verticalAccuracyM: number
  speedAccuracyMps: number
  /** Age of the differential corrections, or null without corrections. */
  correctionAgeS: number | null
  /** Distance to the RTK base, or null when not an RTK solution. */
  baselineM: number | null
}

export const gnssQualityPolicy = Object.freeze({
  minimumSatellites: 6,
  minimumRtkSatellites: 8,
  maximumPdop: 4,
  maximumDgnssCorrectionAgeS: 30,
  maximumRtkCorrectionAgeS: 10,
  maximumRtkBaselineM: 20000,
  floorsM: Object.freeze({ single: 2, dgnss: 0.5, 'rtk-float': 0.2, 'rtk-fixed': 0.01 }),
  rtkFixedPartsPerMillion: 1,
  verticalFactor: 2,
  minimumSpeedSigmaMps: 0.05,
  /**
   * How a re-acquired fixed solution is treated for `fixedHoldMs`: at fixed precision, at float
   * precision, or withheld from fusion.
   */
  reacquisition: 'withhold' as GnssReacquisition,
  fixedHoldMs: 2000,
  /** Maximum elapsed gap between consecutive reports before resetting RTK-fixed hold continuity. */
  maximumEpochGapMs: 2000,
  /** Minimum consecutive RTK-fixed samples required alongside fixedHoldMs before admitting fixed sigma. */
  minimumFixedHoldSamples: 1,
})
export type GnssQualityPolicy = Omit<typeof gnssQualityPolicy, 'maximumEpochGapMs' | 'minimumFixedHoldSamples'> & { readonly maximumEpochGapMs?: number, readonly minimumFixedHoldSamples?: number }

export interface GnssQuality {
  admitted: boolean
  /** The fix kind the variance was computed for, after downgrades. */
  effectiveKind: GnssFixKind
  reasons: string[]
  positionSigmaM: SensorVector | null
  velocitySigmaMps: SensorVector | null
}

const kinds: readonly GnssFixKind[] = ['none', 'single', 'dgnss', 'rtk-float', 'rtk-fixed']
const nonNegative = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0

export function createGnssQualityQualifier(policy: GnssQualityPolicy = gnssQualityPolicy) {
  const maxEpochGapMs = policy?.maximumEpochGapMs ?? policy?.fixedHoldMs
  const minFixedHoldSamples = policy?.minimumFixedHoldSamples ?? 1
  if (!policy || typeof policy !== 'object'
    || !Number.isSafeInteger(policy.minimumSatellites) || policy.minimumSatellites < 4
    || !Number.isSafeInteger(policy.minimumRtkSatellites) || policy.minimumRtkSatellites < policy.minimumSatellites
    || !Number.isFinite(policy.maximumPdop) || policy.maximumPdop <= 0
    || !Number.isFinite(policy.maximumDgnssCorrectionAgeS) || policy.maximumDgnssCorrectionAgeS <= 0
    || !Number.isFinite(policy.maximumRtkCorrectionAgeS) || policy.maximumRtkCorrectionAgeS <= 0
    || !Number.isFinite(policy.maximumRtkBaselineM) || policy.maximumRtkBaselineM <= 0
    || !policy.floorsM || !(['single', 'dgnss', 'rtk-float', 'rtk-fixed'] as const).every(k => Number.isFinite(policy.floorsM[k]) && policy.floorsM[k] > 0)
    || !Number.isFinite(policy.rtkFixedPartsPerMillion) || policy.rtkFixedPartsPerMillion < 0
    || !Number.isFinite(policy.verticalFactor) || policy.verticalFactor <= 0
    || !Number.isFinite(policy.minimumSpeedSigmaMps) || policy.minimumSpeedSigmaMps <= 0
    || !['fixed', 'float', 'withhold'].includes(policy.reacquisition)
    || !Number.isFinite(policy.fixedHoldMs) || policy.fixedHoldMs < 0
    || !Number.isFinite(maxEpochGapMs) || maxEpochGapMs < 0
    || !Number.isSafeInteger(minFixedHoldSamples) || minFixedHoldSamples < 1) {
    throw new RangeError('Invalid GNSS quality policy')
  }
  const cfg: GnssQualityPolicy = {
    ...policy,
    floorsM: {
      single: policy.floorsM.single,
      dgnss: policy.floorsM.dgnss,
      'rtk-float': policy.floorsM['rtk-float'],
      'rtk-fixed': policy.floorsM['rtk-fixed'],
    },
    maximumEpochGapMs: maxEpochGapMs,
    minimumFixedHoldSamples: minFixedHoldSamples,
  }
  let fixedSinceMs: number | null = null, fixedSamples = 0, lastAtMs = -Infinity
  const resetFixed = () => { fixedSinceMs = null; fixedSamples = 0 }
  return {
    qualify(report: GnssQualityReport): GnssQuality {
      const refuse = (reason: string): GnssQuality => ({ admitted: false, effectiveKind: 'none', reasons: [reason], positionSigmaM: null, velocitySigmaMps: null })
      if (!report || !Number.isSafeInteger(report.atMs) || report.atMs < 0 || report.atMs <= lastAtMs || !kinds.includes(report.fixKind) || !Number.isSafeInteger(report.satellites) || report.satellites < 0
        || ![report.pdop, report.horizontalAccuracyM, report.verticalAccuracyM, report.speedAccuracyMps].every(nonNegative)
        || (report.correctionAgeS !== null && !nonNegative(report.correctionAgeS)) || (report.baselineM !== null && !nonNegative(report.baselineM))) {
        resetFixed()
        return refuse('gnss-quality-invalid')
      }
      if (lastAtMs !== -Infinity && report.atMs - lastAtMs > maxEpochGapMs) resetFixed()
      lastAtMs = report.atMs
      const reasons: string[] = []
      let kind = report.fixKind
      if (kind === 'none') { resetFixed(); return refuse('gnss-no-fix') }
      if (report.satellites < cfg.minimumSatellites) { resetFixed(); return refuse('gnss-too-few-satellites') }
      if (report.pdop > cfg.maximumPdop) { resetFixed(); return refuse('gnss-pdop') }
      if ((kind === 'rtk-float' || kind === 'rtk-fixed') && report.satellites < cfg.minimumRtkSatellites) { kind = 'dgnss'; reasons.push('rtk-too-few-satellites') }
      if ((kind === 'rtk-float' || kind === 'rtk-fixed') && (report.correctionAgeS === null || report.correctionAgeS > cfg.maximumRtkCorrectionAgeS)) { kind = 'single'; reasons.push('rtk-corrections-stale') }
      if (kind === 'dgnss' && (report.correctionAgeS === null || report.correctionAgeS > cfg.maximumDgnssCorrectionAgeS)) { kind = 'single'; reasons.push('dgnss-corrections-stale') }
      if (kind === 'rtk-fixed' && (report.baselineM === null || report.baselineM > cfg.maximumRtkBaselineM)) { kind = 'rtk-float'; reasons.push('rtk-baseline') }
      if (kind === 'rtk-fixed') {
        fixedSinceMs ??= report.atMs
        fixedSamples++
        if ((report.atMs - fixedSinceMs < cfg.fixedHoldMs || fixedSamples < minFixedHoldSamples) && cfg.reacquisition !== 'fixed') {
          if (cfg.reacquisition === 'withhold') return { admitted: false, effectiveKind: 'rtk-fixed', reasons: [...reasons, 'rtk-fixed-not-held'], positionSigmaM: null, velocitySigmaMps: null }
          kind = 'rtk-float'; reasons.push('rtk-fixed-not-held')
        }
      }
      else resetFixed()
      const floor = kind === 'rtk-fixed' ? cfg.floorsM['rtk-fixed'] + cfg.rtkFixedPartsPerMillion * 1e-6 * report.baselineM! : cfg.floorsM[kind as Exclude<GnssFixKind, 'none'>]
      const horizontal = Math.max(report.horizontalAccuracyM, floor), vertical = Math.max(report.verticalAccuracyM, floor * cfg.verticalFactor)
      const speed = Math.max(report.speedAccuracyMps, cfg.minimumSpeedSigmaMps)
      return { admitted: true, effectiveKind: kind, reasons, positionSigmaM: [horizontal, horizontal, vertical], velocitySigmaMps: [speed, speed, speed * cfg.verticalFactor] }
    },
  }
}

/** An EKF GNSS sample with the qualified variances, or null when the fix is not admitted. */
export function qualifiedGnssSample(positionM: SensorVector, velocityMps: SensorVector, quality: GnssQuality, antennaBodyM?: SensorVector): InertialGnssSample | null {
  if (!quality.admitted || !quality.positionSigmaM || !quality.velocitySigmaMps) return null
  return { positionM: [...positionM], velocityMps: [...velocityMps], positionVariance: quality.positionSigmaM.map(s => s * s) as SensorVector, velocityVariance: quality.velocitySigmaMps.map(s => s * s) as SensorVector, ...(antennaBodyM ? { antennaBodyM: [...antennaBodyM] as SensorVector } : {}) }
}
