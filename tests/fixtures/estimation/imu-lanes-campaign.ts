/**
 * Seeded redundant-IMU campaign for estimator lanes.
 *
 * The Monte Carlo truth carries two IMUs with independent biases, bias walks and noise. IMU `b` is
 * the initial primary. From 15 s it fails one of three ways: a 1.5 m/s^2 accelerometer step, a gyro
 * that freezes at its last output, or a 0.05 rad/s gyro bias step. GNSS runs throughout. `single`
 * is one EKF on IMU `b`; `lanes` runs a lane per IMU and reports the primary's state.
 */
import type { InertialImuSample } from '../../../resources/functions/drone/estimation/inertial-ekf'
import { createEstimatorLanes } from '../../../resources/functions/drone/estimation/estimator-lanes'
import { createInertialEkf } from '../../../resources/functions/drone/estimation/inertial-ekf'
import { campaign, seededNormal, simulateInertialRun } from './inertial-monte-carlo'

type V3 = [number, number, number]

export const imuLaneScenarios = ['none', 'accel-step', 'gyro-frozen', 'gyro-bias-step'] as const
export type ImuLaneScenario = typeof imuLaneScenarios[number]
export const imuLaneCampaign = { seconds: 40, faultAtS: 15, accelStepMps2: [1.5, 0, 0] as V3, gyroBiasStepRadS: [0, 0, 0.05] as V3 }

export interface ImuLaneReport {
  scenario: ImuLaneScenario
  mode: 'single' | 'lanes'
  maxHorizontalErrorAfterFaultM: number
  finalHorizontalErrorM: number
  /** Seconds from the fault to the first switch away from `b`, or null. */
  switchedAfterS: number | null
  switches: number
  primary: string
}

export function runImuLaneCampaign(scenario: ImuLaneScenario, mode: 'single' | 'lanes', seed = 41): ImuLaneReport {
  const c = imuLaneCampaign, { noise, initialSigma: s } = campaign
  const run = simulateInertialRun(seed, c.seconds), normal = seededNormal(seed + 1000)
  const dt = 0.01
  // IMU `a` is the fixture's own; IMU `b` draws its own bias and noise against the same truth.
  const bg: V3 = [0, 1, 2].map(() => s.gyroBiasRadS * normal()) as V3, ba: V3 = [0, 1, 2].map(() => s.accelBiasMps2 * normal()) as V3
  let frozen: V3 | null = null
  const imuB = run.truth.map((t, k): InertialImuSample => {
    for (let i = 0; i < 3; i++) { bg[i] = bg[i]! + noise.gyroBiasWalk * Math.sqrt(dt) * normal(); ba[i] = ba[i]! + noise.accelBiasWalk * Math.sqrt(dt) * normal() }
    const atUs = run.imu[k]!.atUs, faulted = atUs / 1e6 > c.faultAtS
    let gyro = t.angularRateRadS.map((x, i) => x + bg[i]! + noise.gyroDensity / Math.sqrt(dt) * normal()) as V3
    let force = t.specificForceMps2.map((x, i) => x + ba[i]! + noise.accelDensity / Math.sqrt(dt) * normal()) as V3
    if (faulted && scenario === 'accel-step') force = force.map((x, i) => x + c.accelStepMps2[i]!) as V3
    if (faulted && scenario === 'gyro-bias-step') gyro = gyro.map((x, i) => x + c.gyroBiasStepRadS[i]!) as V3
    if (scenario === 'gyro-frozen') { if (faulted) { frozen ??= gyro; gyro = [...frozen] } }
    return { atUs, angularRateRadS: gyro, specificForceMps2: force }
  })
  const single = mode === 'single' ? createInertialEkf(noise, run.initial) : null
  const lanes = mode === 'lanes' ? createEstimatorLanes(noise, run.initial, ['b', 'a']) : null
  let fix = 0, maxError = 0, final = 0
  for (let k = 0; k < run.imu.length; k++) {
    const atUs = run.imu[k]!.atUs
    if (single) single.predict(imuB[k]!)
    else lanes!.imu({ a: run.imu[k]!, b: imuB[k]! })
    if (run.gnss[fix]?.capturedAtUs === atUs) {
      const sample = run.gnss[fix++]!.sample
      if (single) single.correctGnss(sample)
      else lanes!.gnss(sample, atUs)
    }
    const state = single ? single.state() : lanes!.state(), truth = run.truth[k]!
    const error = Math.hypot(truth.positionM[0] - state.positionM[0]!, truth.positionM[1] - state.positionM[1]!)
    if (atUs / 1e6 > c.faultAtS) maxError = Math.max(maxError, error)
    final = error
  }
  const switches = lanes?.switches() ?? []
  const away = switches.find(s => s.from === 'b' && s.atUs / 1e6 > c.faultAtS)
  return { scenario, mode, maxHorizontalErrorAfterFaultM: maxError, finalHorizontalErrorM: final, switchedAfterS: away ? away.atUs / 1e6 - c.faultAtS : null, switches: switches.length, primary: lanes?.primary() ?? 'b' }
}

if (import.meta.main) for (const scenario of imuLaneScenarios) for (const mode of ['single', 'lanes'] as const) console.log(JSON.stringify(runImuLaneCampaign(scenario, mode)))
