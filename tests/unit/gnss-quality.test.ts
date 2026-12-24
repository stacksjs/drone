import type { GnssQualityReport } from '../../resources/functions/drone/estimation/gnss-quality'
import type { SensorVector } from '../../resources/functions/drone/sensors/types'
import { describe, expect, test } from 'bun:test'
import { createGnssQualityQualifier, gnssQualityPolicy, qualifiedGnssSample } from '../../resources/functions/drone/estimation/gnss-quality'
import { runRtkCampaign } from '../fixtures/estimation/rtk-campaign'

const report = (atMs: number, overrides: Partial<GnssQualityReport> = {}): GnssQualityReport => ({ atMs, fixKind: 'rtk-fixed', satellites: 14, pdop: 1.4, horizontalAccuracyM: 0.005, verticalAccuracyM: 0.01, speedAccuracyMps: 0.02, correctionAgeS: 1, baselineM: 2000, ...overrides })

describe('GNSS quality qualifier', () => {
  test('floors reported accuracy by fix kind and refuses unusable fixes', () => {
    const q = createGnssQualityQualifier({ ...gnssQualityPolicy, reacquisition: 'fixed' })
    const fixed = q.qualify(report(0))
    // 1 cm plus 1 ppm of a 2 km baseline: 1.2 cm, above the receiver's optimistic 5 mm.
    expect(fixed.effectiveKind).toBe('rtk-fixed')
    expect(fixed.positionSigmaM![0]).toBeCloseTo(0.012, 9)
    expect(fixed.positionSigmaM![2]).toBeCloseTo(0.024, 9)
    expect(fixed.velocitySigmaMps).toEqual([0.05, 0.05, 0.1])
    expect(q.qualify(report(200, { fixKind: 'single', horizontalAccuracyM: 0.8 })).positionSigmaM![0]).toBe(2)
    expect(q.qualify(report(400, { fixKind: 'single', horizontalAccuracyM: 3.5 })).positionSigmaM![0]).toBe(3.5)
    expect(q.qualify(report(600, { fixKind: 'none' })).reasons).toEqual(['gnss-no-fix'])
    expect(q.qualify(report(800, { satellites: 5 })).reasons).toEqual(['gnss-too-few-satellites'])
    expect(q.qualify(report(1000, { pdop: 6 })).reasons).toEqual(['gnss-pdop'])
    expect(q.qualify(report(1000)).reasons).toEqual(['gnss-quality-invalid'])
    expect(q.qualify(report(1200, { horizontalAccuracyM: Number.NaN })).reasons).toEqual(['gnss-quality-invalid'])
  })

  test('downgrades RTK on stale corrections, long baselines and few satellites', () => {
    const q = createGnssQualityQualifier({ ...gnssQualityPolicy, reacquisition: 'fixed' })
    const stale = q.qualify(report(0, { correctionAgeS: 12 }))
    expect([stale.effectiveKind, stale.reasons]).toEqual(['single', ['rtk-corrections-stale']])
    const far = q.qualify(report(200, { baselineM: 25000 }))
    expect([far.effectiveKind, far.reasons, far.positionSigmaM![0]]).toEqual(['rtk-float', ['rtk-baseline'], 0.2])
    const sparse = q.qualify(report(400, { satellites: 7 }))
    expect([sparse.effectiveKind, sparse.reasons]).toEqual(['dgnss', ['rtk-too-few-satellites']])
    const staleDgnss = q.qualify(report(600, { fixKind: 'dgnss', correctionAgeS: null }))
    expect([staleDgnss.effectiveKind, staleDgnss.reasons]).toEqual(['single', ['dgnss-corrections-stale']])
  })

  test('re-acquired fixed solutions are withheld, downgraded or trusted by policy', () => {
    const withhold = createGnssQualityQualifier()
    expect(withhold.qualify(report(0, { fixKind: 'rtk-float' })).admitted).toBe(true)
    expect(withhold.qualify(report(200)).admitted).toBe(false)
    expect(withhold.qualify(report(2000)).reasons).toEqual(['rtk-fixed-not-held'])
    expect(withhold.qualify(report(2200)).effectiveKind).toBe('rtk-fixed')
    // Any break restarts the hold.
    withhold.qualify(report(2400, { fixKind: 'rtk-float' }))
    expect(withhold.qualify(report(2600)).admitted).toBe(false)
    const float = createGnssQualityQualifier({ ...gnssQualityPolicy, reacquisition: 'float' })
    expect(float.qualify(report(0)).effectiveKind).toBe('rtk-float')
    expect(float.qualify(report(2000)).effectiveKind).toBe('rtk-fixed')
    const quality = float.qualify(report(2200))
    expect(qualifiedGnssSample([1, 2, 3], [0, 0, 0], quality, [0, 0, -0.1])).toEqual({ positionM: [1, 2, 3], velocityMps: [0, 0, 0], positionVariance: quality.positionSigmaM!.map(s => s * s) as SensorVector, velocityVariance: quality.velocitySigmaMps!.map(s => s * s) as SensorVector, antennaBodyM: [0, 0, -0.1] })
    expect(qualifiedGnssSample([1, 2, 3], [0, 0, 0], withhold.qualify(report(2800, { fixKind: 'none' })))).toBeNull()
  })

  test('withholding keeps the inertial EKF consistent through a wrong-integer fix', () => {
    const small = [0.04, -0.03, 0.05] as [number, number, number]
    const naiveSmall = runRtkCampaign(false, { wrongFixOffsetM: small })
    const withheldSmall = runRtkCampaign(true, { wrongFixOffsetM: small })
    // A 5 cm wrong fix passes the EKF gate and leaves the filter overconfident.
    expect(naiveSmall.rejected).toBe(0)
    expect(naiveSmall.maxNormalizedErrorAroundWrongFix).toBeGreaterThan(4)
    expect(withheldSmall.maxNormalizedErrorAroundWrongFix).toBeLessThan(2)
    // Float precision lets a large wrong fix past the gate that fixed precision rejects.
    const floatLarge = runRtkCampaign(true, { reacquisition: 'float' })
    const withheldLarge = runRtkCampaign(true)
    expect(runRtkCampaign(false).rejected).toBeGreaterThan(0)
    expect(floatLarge.rejected).toBe(0)
    expect(floatLarge.maxNormalizedErrorAroundWrongFix).toBeGreaterThan(3)
    expect(withheldLarge.maxNormalizedErrorAroundWrongFix).toBeLessThan(2)
    expect(withheldLarge.notAdmitted).toBeGreaterThan(0)
    expect(withheldLarge.finalErrorM).toBeLessThan(0.02)
  })
})
