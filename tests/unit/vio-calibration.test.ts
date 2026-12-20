import type { Quaternion } from '../../resources/functions/drone/estimation/frames'
import type { InertialCameraExtrinsics } from '../../resources/functions/drone/estimation/inertial-ekf'
import { describe, expect, test } from 'bun:test'
import { multiplyQuaternion, normalizeQuaternion } from '../../resources/functions/drone/estimation/frames'
import { createDelayedInertialFusion } from '../../resources/functions/drone/estimation/inertial-delayed'
import { createInertialEkf, predictVisualVelocity, rotationQuaternion } from '../../resources/functions/drone/estimation/inertial-ekf'
import { estimateCameraRotation, rotationAngleRad } from '../../resources/functions/drone/estimation/vio-calibration'
import { campaign, simulateInertialRun } from '../fixtures/estimation/inertial-monte-carlo'
import { runVioCampaign, vioCampaign } from '../fixtures/estimation/vio-campaign'

type V3 = [number, number, number]
const degree = Math.PI / 180
const mount: InertialCameraExtrinsics = vioCampaign.truth
const rotate = (q: Quaternion, v: V3): V3 => predictVisualVelocity({ velocityMps: v, quaternionWxyz: [1, 0, 0, 0], gyroBiasRadS: [0, 0, 0] }, [0, 0, 0], { cameraToBodyWxyz: [q[0], -q[1], -q[2], -q[3]], cameraBodyM: [0, 0, 0] }).velocityCameraMps as V3

describe('visual velocity fusion and camera calibration', () => {
  test('the visual velocity Jacobian matches central differences', () => {
    const nominal = { velocityMps: [1.2, -0.7, 0.3] as V3, quaternionWxyz: normalizeQuaternion([0.95, 0.1, -0.2, 0.22]), gyroBiasRadS: [0.01, -0.02, 0.005] as V3 }
    const rate: V3 = [0.4, -0.3, 0.6], h = 1e-6
    const { jacobian } = predictVisualVelocity(nominal, rate, mount)
    const perturbed = (k: number, sign: number) => {
      const d = sign * h, v = [...nominal.velocityMps] as V3, bg = [...nominal.gyroBiasRadS] as V3
      let q = nominal.quaternionWxyz
      if (k >= 3 && k < 6) v[k - 3]! += d
      if (k >= 6 && k < 9) q = normalizeQuaternion(multiplyQuaternion(q, rotationQuaternion([0, 1, 2].map(i => (i === k - 6 ? d : 0)) as V3)))
      if (k >= 9 && k < 12) bg[k - 9]! += d
      return predictVisualVelocity({ velocityMps: v, quaternionWxyz: q, gyroBiasRadS: bg }, rate, mount).velocityCameraMps
    }
    for (let k = 0; k < 15; k++) {
      const plus = perturbed(k, 1), minus = perturbed(k, -1)
      for (let i = 0; i < 3; i++) expect(jacobian[i * 15 + k]!).toBeCloseTo((plus[i]! - minus[i]!) / (2 * h), 6)
    }
  })

  test('a late visual velocity through the delayed wrapper equals the on-time update', () => {
    const run = simulateInertialRun(5, 2)
    const onTime = createInertialEkf(campaign.noise, run.initial), late = createInertialEkf(campaign.noise, run.initial), fusion = createDelayedInertialFusion(late)
    const sample = { velocityCameraMps: [0.1, -0.2, 2] as V3, variance: [0.0025, 0.0025, 0.0025] as V3, extrinsics: mount }
    for (let k = 0; k < 120; k++) {
      onTime.predict(run.imu[k]!)
      fusion.imu(run.imu[k]!)
      if (k === 89) expect(onTime.correctVisualVelocity(sample).accepted).toBe(true)
    }
    expect(fusion.visualVelocity(sample, run.imu[89]!.atUs).accepted).toBe(true)
    const a = onTime.state(), b = late.state()
    for (let i = 0; i < 3; i++) {
      expect(b.positionM[i]!).toBeCloseTo(a.positionM[i]!, 9)
      expect(b.velocityMps[i]!).toBeCloseTo(a.velocityMps[i]!, 9)
    }
    expect(onTime.correctVisualVelocity({ ...sample, extrinsics: { ...mount, cameraToBodyWxyz: [1, 0, 0, 0.5] } })).toEqual({ accepted: false, reason: 'invalid-input', nis: null, dof: 3 })
    expect(onTime.correctVisualVelocity({ ...sample, variance: [0, 1, 1] })).toEqual({ accepted: false, reason: 'invalid-input', nis: null, dof: 3 })
  })

  test('Horn fit recovers a rotation, ignores a constant offset when centred and refuses one direction', () => {
    const truth = normalizeQuaternion([0.8, 0.3, -0.4, 0.33])
    const camera = Array.from({ length: 80 }, (_, i) => [Math.sin(i / 3), Math.cos(i / 5), 0.5 * Math.sin(i / 7 + 1)] as V3)
    // body = C camera, built with the inverse of the camera-from-body helper.
    const body = camera.map(v => rotate(truth, v))
    const exact = estimateCameraRotation(camera.map((c, i) => ({ camera: c, body: body[i]! })))!
    expect(rotationAngleRad(exact.cameraToBodyWxyz, truth)).toBeLessThan(1e-6)
    expect(exact.residualRms).toBeLessThan(1e-9)
    const offset = camera.map((c, i) => ({ camera: c, body: body[i]!.map(x => x + 0.05) as V3 }))
    expect(rotationAngleRad(estimateCameraRotation(offset)!.cameraToBodyWxyz, truth)).toBeGreaterThan(1e-4)
    expect(rotationAngleRad(estimateCameraRotation(offset, { center: true })!.cameraToBodyWxyz, truth)).toBeLessThan(1e-6)
    expect(estimateCameraRotation(camera.map(() => ({ camera: [1, 0, 0] as V3, body: [0, 1, 0] as V3 })))).toBeNull()
    expect(estimateCameraRotation(camera.slice(0, 10).map((c, i) => ({ camera: c, body: body[i]! })))).toBeNull()
  })

  test('calibrating from angular rate recovers mount and latency and keeps the outage consistent', () => {
    const declared = runVioCampaign('declared'), calibrated = runVioCampaign('calibrated'), truth = runVioCampaign('truth')
    expect(calibrated.latencyUs).toBe(vioCampaign.latencyUs)
    expect(calibrated.rotationErrorRad).toBeLessThan(0.5 * degree)
    expect(declared.rotationErrorRad).toBeGreaterThan(3 * degree)
    expect(declared.maxNormalizedOutageError).toBeGreaterThan(3)
    expect(calibrated.maxNormalizedOutageError).toBeLessThan(2.6)
    expect(calibrated.finalHorizontalErrorM).toBeLessThan(declared.finalHorizontalErrorM)
    expect(Math.abs(calibrated.finalHorizontalErrorM - truth.finalHorizontalErrorM)).toBeLessThan(0.2)
  })
})
