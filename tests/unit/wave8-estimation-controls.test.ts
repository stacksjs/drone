import { describe, expect, test } from 'bun:test'
import { identifyRateAxes } from '../../resources/functions/drone/controls/identification'
import { discreteLqrGain } from '../../resources/functions/drone/controls/lqr'
import { spectralRadius } from '../../resources/functions/drone/controls/margins'
import { createDynamicNotch } from '../../resources/functions/drone/controls/notch'
import { createFlowQualityQualifier, flowQualityPolicy } from '../../resources/functions/drone/estimation/flow-quality'
import { createGnssQualityQualifier, gnssQualityPolicy } from '../../resources/functions/drone/estimation/gnss-quality'
import { createImuDeltaAccumulator } from '../../resources/functions/drone/estimation/imu-delta'
import { createInertialEkf } from '../../resources/functions/drone/estimation/inertial-ekf'

describe('Wave 8 Chunk 5: estimation and controls', () => {
  test('W8-5.1 & W8-5.5: magnetometer rejects near-vertical measured field and restore rejects future headingAtUs', () => {
    const ekf = createInertialEkf(
      { gyroDensity: 0.005, accelDensity: 0.05, gyroBiasWalk: 0.0005, accelBiasWalk: 0.005 },
      {
        atUs: 1000,
        positionM: [0, 0, -5],
        velocityMps: [0, 0, 0],
        quaternionWxyz: [1, 0, 0, 0],
        sigma: { positionM: 1, velocityMps: 0.5, attitudeRad: [0.05, 0.05, 0.1], gyroBiasRadS: 0.01, accelBiasMps2: 0.1 },
      },
    )
    // Near-vertical measured field against high-latitude reference must not fabricate yaw = declination
    const res = ekf.correctMagnetometer({
      fieldBodyGauss: [0, 0, 0.6],
      referenceNedGauss: [0.06, 0, 0.6],
      sigmaGauss: 0.01,
    })
    expect(res.accepted).toBe(false)
    if (!res.accepted) expect(res.reason).toBe('magnetic-disturbance')

    const saved = ekf.state()
    expect(() => ekf.restore({ ...saved, headingAtUs: saved.atUs + 1 })).toThrow(TypeError)
    expect(() => ekf.restore({ ...saved, headingAtUs: -1 })).toThrow(TypeError)
  })

  test('W8-5.2: GNSS quality qualifier supports minimumFixedHoldSamples alongside fixedHoldMs', () => {
    const q = createGnssQualityQualifier({ ...gnssQualityPolicy, minimumFixedHoldSamples: 3, maximumEpochGapMs: 1000 })
    const make = (atMs: number) => ({
      atMs,
      fixKind: 'rtk-fixed' as const,
      satellites: 14,
      pdop: 1.2,
      horizontalAccuracyM: 0.01,
      verticalAccuracyM: 0.02,
      speedAccuracyMps: 0.02,
      correctionAgeS: 1,
      baselineM: 1000,
    })
    expect(q.qualify(make(0)).admitted).toBe(false)
    expect(q.qualify(make(2000)).admitted).toBe(false) // gap > 1000 ms resets hold
    expect(q.qualify(make(3000)).admitted).toBe(false) // 2nd sample, 1000 ms elapsed
    expect(q.qualify(make(4000)).admitted).toBe(true) // 3rd sample, 2000 ms elapsed
  })

  test('W8-5.7: flow-quality scales normalized [0, 1] quality and supports maximumEpochGapMs dropout recovery', () => {
    const q = createFlowQualityQualifier(0.01, {
      ...flowQualityPolicy,
      maximumQuality: 1,
      minimumQuality: 0.25,
      recoverSamples: 2,
      maximumEpochGapMs: 200,
    })
    const first = q.qualify({ atMs: 100, quality: 0.5, flowRadS: [0.1, 0] })
    expect(first.admitted).toBe(true)
    // (1 / 0.5)^2 * 0.01 = 0.04 (not clamped to 1!)
    expect(first.variance).toBeCloseTo(0.04, 9)

    // Dropout > 200 ms triggers recoverSamples
    const afterGap = q.qualify({ atMs: 500, quality: 1, flowRadS: [0.1, 0] })
    expect(afterGap.admitted).toBe(false)
    expect(afterGap.reasons).toEqual(['flow-recovering'])
    expect(q.qualify({ atMs: 520, quality: 1, flowRadS: [0.1, 0] }).admitted).toBe(false)
    expect(q.qualify({ atMs: 540, quality: 1, flowRadS: [0.1, 0] }).admitted).toBe(true)
  })

  test('W8-5.8: IMU delta accumulator weights variable-dt coning/sculling slopes cleanly', () => {
    const acc = createImuDeltaAccumulator(0)
    expect(acc.add({ atUs: 2000, deltaAngleRad: [0.002, 0, 0], deltaVelocityMps: [0, 0, -0.02] }).accepted).toBe(true)
    expect(acc.add({ atUs: 6000, deltaAngleRad: [0, 0.004, 0], deltaVelocityMps: [0, 0, -0.04] }).accepted).toBe(true)
    const d = acc.take()!
    expect(d.increments).toBe(2)
    expect(d.coningRad).toBeGreaterThan(0)
  })

  test('W8-5.9, W8-5.10, W8-5.11 & W8-5.12: LQR symmetry, dynamic notch reset, spectralRadius normalization, identification validation', () => {
    const solved = discreteLqrGain([1, 0.02, 0, 1], [0.0002, 0.02], [1, 0.1], 1)
    expect(Math.abs(solved.cost[1]! - solved.cost[2]!)).toBe(0)

    const notch = createDynamicNotch({ sampleHz: 200, q: 4, harmonic: 1, minimumHz: 20 })
    const out1 = notch.step(1, 300)
    expect(Number.isFinite(out1)).toBe(true)
    notch.reset()
    expect(notch.step(0, 300)).toBe(0)

    // Large matrix entries (> 1e154) must not overflow on first squaring
    expect(spectralRadius([1e160, 0, 0, 1e160], 2)).toBeCloseTo(1e160, -150)
    expect(() => spectralRadius([1, 2], 2)).toThrow(RangeError)
    expect(() => identifyRateAxes([null as never], { motorTimeConstantS: 0.04 })).toThrow(RangeError)
  })
})
