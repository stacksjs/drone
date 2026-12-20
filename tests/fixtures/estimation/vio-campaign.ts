/**
 * Seeded visual-velocity extrinsics and latency campaign for the inertial EKF.
 *
 * The Monte Carlo truth and IMU carry GNSS for 15 s, then only a camera-frame velocity at 20 Hz from
 * a forward camera pitched 30 degrees down, 12 cm ahead of the IMU. Each velocity arrives 60 ms after
 * its capture. The declared mounting is 3 degrees off in yaw and 2 in roll.
 *
 * - `declared` fuses at arrival through the declared mounting.
 * - `calibrated` fits the rotation and latency between 3 s and 15 s from the camera's angular rate
 *   against the bias-corrected gyro, then fuses through the fitted rotation at the fitted capture
 *   epoch with the delayed wrapper.
 * - `truth` fuses through the true mounting at the true capture epoch.
 *
 * Visual velocity is fused only after GNSS is lost, in every mode.
 */
import type { Quaternion } from '../../../resources/functions/drone/estimation/frames'
import type { InertialCameraExtrinsics } from '../../../resources/functions/drone/estimation/inertial-ekf'
import { multiplyQuaternion } from '../../../resources/functions/drone/estimation/frames'
import { createDelayedInertialFusion } from '../../../resources/functions/drone/estimation/inertial-delayed'
import { createInertialEkf, predictVisualVelocity, rotationQuaternion } from '../../../resources/functions/drone/estimation/inertial-ekf'
import { estimateCameraLatency, rotationAngleRad } from '../../../resources/functions/drone/estimation/vio-calibration'
import { campaign, seededNormal, simulateInertialRun } from './inertial-monte-carlo'

type V3 = [number, number, number]
const degree = Math.PI / 180
/** Optical frame (x right, y down, z forward) to BODY_FRD, looking forward. */
const neutralOptical: Quaternion = [0.5, 0.5, 0.5, 0.5]

export const vioCampaign = {
  seconds: 40,
  gnssLostAtS: 15,
  calibrateFromS: 3,
  vioHz: 20,
  latencyUs: 60000,
  sigmaMps: 0.05,
  /** Noise on the camera angular rate a front end derives from its orientation. */
  rateSigmaRadS: 0.01,
  truth: { cameraToBodyWxyz: multiplyQuaternion(rotationQuaternion([0, -30 * degree, 0]), neutralOptical), cameraBodyM: [0.12, 0, 0.04] as V3 } satisfies InertialCameraExtrinsics,
  declaredError: [2 * degree, 0, 3 * degree] as V3,
  latencyCandidatesUs: Array.from({ length: 16 }, (_, i) => i * 10000),
  /** Rotation manoeuvre flown during calibration, under GNSS. */
  excitation: { amplitudeRadS: 0.8, frequencyHz: 0.7, fromS: 3, untilS: 13 },
}

export interface VioCampaignReport {
  mode: 'declared' | 'calibrated' | 'truth'
  rotationErrorRad: number
  latencyUs: number
  accepted: number
  rejected: number
  finalHorizontalErrorM: number
  maxNormalizedOutageError: number
}

export function runVioCampaign(mode: VioCampaignReport['mode'], seed = 31, options: { excitation?: boolean } = {}): VioCampaignReport {
  const c = vioCampaign
  const run = simulateInertialRun(seed, c.seconds, options.excitation === false ? undefined : c.excitation), normal = seededNormal(seed + 7)
  const ekf = createInertialEkf(campaign.noise, run.initial), fusion = createDelayedInertialFusion(ekf, { historySamples: 64 })
  const declared: InertialCameraExtrinsics = { ...c.truth, cameraToBodyWxyz: multiplyQuaternion(rotationQuaternion(c.declaredError), c.truth.cameraToBodyWxyz) }
  const imuEvery = 100 / c.vioHz, latencySteps = c.latencyUs / 10000
  // Bias-corrected gyro at each IMU epoch, for calibration.
  const gyroHistory = new Map<number, V3>()
  const pending: { arrivedAtUs: number, capturedAtUs: number, cameraMps: V3, cameraRateRadS: V3 }[] = []
  const collected: { arrivedAtUs: number, camera: V3 }[] = []
  const toCamera = (x: V3): V3 => { const q = c.truth.cameraToBodyWxyz; return predictVisualVelocity({ velocityMps: x, quaternionWxyz: [1, 0, 0, 0], gyroBiasRadS: [0, 0, 0] }, [0, 0, 0], { cameraToBodyWxyz: q, cameraBodyM: [0, 0, 0] }).velocityCameraMps as V3 }
  let extrinsics = mode === 'truth' ? c.truth : declared, latencyUs = mode === 'truth' ? c.latencyUs : 0, fitted = mode !== 'calibrated'
  let gnss = 0, accepted = 0, rejected = 0, normalized = 0
  for (let k = 0; k < run.imu.length; k++) {
    const imu = run.imu[k]!, tS = imu.atUs / 1e6, truth = run.truth[k]!
    fusion.imu(imu)
    if (run.gnss[gnss]?.capturedAtUs === imu.atUs) {
      const fix = run.gnss[gnss++]!
      if (tS < c.gnssLostAtS) fusion.gnss(fix.sample, fix.capturedAtUs)
    }
    const state = ekf.state()
    gyroHistory.set(imu.atUs, imu.angularRateRadS.map((x, i) => x - state.gyroBiasRadS[i]!) as V3)
    // Capture from truth with the true mounting; deliver it latencySteps IMU samples later.
    if ((k + 1) % imuEvery === 0) {
      const v = predictVisualVelocity({ velocityMps: truth.velocityMps, quaternionWxyz: truth.quaternionWxyz, gyroBiasRadS: [0, 0, 0] }, truth.angularRateRadS, c.truth).velocityCameraMps
      const arrival = run.imu[k + latencySteps]
      const rate = toCamera(truth.angularRateRadS)
      if (arrival) pending.push({ arrivedAtUs: arrival.atUs, capturedAtUs: imu.atUs, cameraMps: v.map(x => x + c.sigmaMps * normal()) as V3, cameraRateRadS: rate.map(x => x + c.rateSigmaRadS * normal()) as V3 })
    }
    while (pending.length && pending[0]!.arrivedAtUs <= imu.atUs) {
      const sample = pending.shift()!
      if (tS < c.gnssLostAtS) { if (tS >= c.calibrateFromS) collected.push({ arrivedAtUs: sample.arrivedAtUs, camera: sample.cameraRateRadS }); continue }
      if (!fitted) {
        // Gyro averaged over a window centred on the epoch: less noise, no timing shift.
        const averaged = (atUs: number): V3 | null => {
          const window = [-20000, -10000, 0, 10000, 20000].map(d => gyroHistory.get(atUs + d))
          return window.every(Boolean) ? [0, 1, 2].map(i => window.reduce((sum, g) => sum + g![i]!, 0) / window.length) as V3 : null
        }
        const fit = estimateCameraLatency(collected, averaged, c.latencyCandidatesUs, { center: true })
        if (fit) { extrinsics = { cameraToBodyWxyz: fit.cameraToBodyWxyz, cameraBodyM: c.truth.cameraBodyM }; latencyUs = fit.latencyUs }
        fitted = true
      }
      const result = fusion.visualVelocity({ velocityCameraMps: sample.cameraMps, variance: [c.sigmaMps ** 2, c.sigmaMps ** 2, c.sigmaMps ** 2], extrinsics }, sample.arrivedAtUs - latencyUs)
      if (result.accepted) accepted++
      else rejected++
    }
    if (tS > c.gnssLostAtS) {
      const now = ekf.state()
      const error = Math.hypot(truth.positionM[0] - now.positionM[0]!, truth.positionM[1] - now.positionM[1]!)
      normalized = Math.max(normalized, error / Math.sqrt(now.covariance[0]! + now.covariance[16]!))
    }
  }
  const final = ekf.state(), truth = run.truth.at(-1)!
  return { mode, rotationErrorRad: rotationAngleRad(extrinsics.cameraToBodyWxyz, c.truth.cameraToBodyWxyz), latencyUs, accepted, rejected, finalHorizontalErrorM: Math.hypot(truth.positionM[0] - final.positionM[0]!, truth.positionM[1] - final.positionM[1]!), maxNormalizedOutageError: normalized }
}

if (import.meta.main) for (const mode of ['declared', 'calibrated', 'truth'] as const) console.log(JSON.stringify(runVioCampaign(mode)))
