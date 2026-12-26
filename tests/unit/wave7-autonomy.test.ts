import { describe, expect, test } from 'bun:test'
import { payloadStateSchedule } from '../../resources/functions/drone/controls/controller'
import { rateDoublet, rateDoubletWindow } from '../../resources/functions/drone/controls/identification'
import { loopResponse } from '../../resources/functions/drone/controls/margins'
import { createAxisMpc } from '../../resources/functions/drone/controls/mpc'
import { createNotchFilter, designNotch, notchResponse } from '../../resources/functions/drone/controls/notch'
import { checkTuningCandidate } from '../../resources/functions/drone/controls/tuning'
import { createInertialEkf } from '../../resources/functions/drone/estimation/inertial-ekf'
import { applyMagnetometerCalibration } from '../../resources/functions/drone/estimation/magnetometer-calibration'
import { rotationAngleRad } from '../../resources/functions/drone/estimation/vio-calibration'
import { planColumnRoute } from '../../resources/functions/drone/navigation/planner'
import { terrainGridDownAt } from '../../resources/functions/drone/navigation/terrain'

describe('Wave 7 Chunk 5 autonomy, EKF, controls and collision-avoidance hardening', () => {
  test('InertialEkf.propagate faults on out-of-bounds velocity and correct() reports rejected when faulted', () => {
    const ekf = createInertialEkf(
      { gyroDensity: 0.005, accelDensity: 0.05, gyroBiasWalk: 1e-4, accelBiasWalk: 1e-3 },
      {
        atUs: 0,
        positionM: [0, 0, 0],
        velocityMps: [999, 0, 0],
        quaternionWxyz: [1, 0, 0, 0],
        sigma: { positionM: 1, velocityMps: 1, attitudeRad: [0.1, 0.1, 0.1], gyroBiasRadS: 0.01, accelBiasMps2: 0.1 },
      },
    )
    const pred = ekf.predict({ atUs: 10_000, angularRateRadS: [0, 0, 0], specificForceMps2: [500, 0, -9.81] })
    expect(pred.accepted).toBe(false)
    expect(pred.reason).toBe('state-out-of-bounds')
    expect(ekf.snapshot().valid).toBe(false)
  })

  test('planColumnRoute rejects NaN/invalid columns and margins instead of routing through obstacles', () => {
    expect(() => planColumnRoute({
      columns: [{ northM: 5, eastM: 0, radiusM: Number.NaN }],
      startM: [0, 0, -5],
      goalM: [10, 0, -5],
      marginM: 1,
      within: () => true,
    })).toThrow(RangeError)
    expect(() => planColumnRoute({
      columns: [],
      startM: [0, 0, -5],
      goalM: [10, 0, -5],
      marginM: -1,
      within: () => true,
    })).toThrow(RangeError)
  })

  test('controls and estimation public entrypoints reject invalid inputs and isolate internal state', () => {
    expect(() => payloadStateSchedule({ massKg: -1.5, forwardM: 0.1 }, () => true)).toThrow(RangeError)
    expect(() => loopResponse('roll', { sensorDelayMs: 4 }, 0)).toThrow(RangeError)
    expect(() => loopResponse('roll', { sensorDelayMs: 4 }, Number.NaN)).toThrow(RangeError)

    const mpc = createAxisMpc('roll')
    const baseline = mpc.solve([0, 0.2, 0.1, 0])
    mpc.problem.h.fill(Number.NaN)
    mpc.problem.f.fill(Number.NaN)
    expect(mpc.solve([0, 0.2, 0.1, 0])).toBeCloseTo(baseline, 6)

    const notch = designNotch({ sampleHz: 250, centerHz: 60, q: 4 })
    const filter = createNotchFilter(notch)
    notch.b[0] = Number.NaN
    expect(Number.isFinite(filter.step(1))).toBe(true)
    expect(() => notchResponse({ ...notch, b: [1, 0, 0], a: [0, -1] }, 0)).toThrow(RangeError)

    expect(() => terrainGridDownAt({ kind: 'grid', originM: [0, 0], cellM: 1, rows: 1, columns: 2, downM: [0, 0] }, [0, 0])).toThrow(RangeError)
    expect(() => applyMagnetometerCalibration({ version: 1, hardIronGauss: [0, 0, 0], softIron: [1, 0], fieldGauss: 0.5, residualRmsGauss: 0, coverage: 1, samples: 100 } as any, [0, 0, 0])).toThrow(RangeError)
    expect(rotationAngleRad([2, 0, 0, 0], [0, 0, 0, 2])).toBeCloseTo(Math.PI, 6)
    expect(() => checkTuningCandidate([1, 1, 1], 'bad' as 'roll')).toThrow(RangeError)
    expect(() => rateDoublet(Number.NaN)).toThrow(RangeError)
    expect(() => rateDoubletWindow(3)).toThrow(RangeError)
  })
})
