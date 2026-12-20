/**
 * Seeded multi-receiver GNSS fault campaign for the inertial EKF.
 *
 * The Monte Carlo truth and IMU carry two or three independent receivers. From 15 s one fault is
 * injected: a 5 m jump on one receiver, a 0.3 m/s drift on one receiver, or a 1.5 m/s^2
 * accelerometer step on the IMU that every receiver contradicts. `naive` fuses every receiver
 * through the EKF gate alone; `isolated` decides each epoch with the fault isolator and
 * reinitializes from the receivers' consensus when it asks to.
 */
import type { InertialGnssSample } from '../../../resources/functions/drone/estimation/inertial-ekf'
import { createGnssFaultIsolator } from '../../../resources/functions/drone/estimation/gnss-isolation'
import { createInertialEkf } from '../../../resources/functions/drone/estimation/inertial-ekf'
import { campaign, seededNormal, simulateInertialRun } from './inertial-monte-carlo'

type V3 = [number, number, number]

export const gnssIsolationScenarios = ['none', 'jump', 'drift', 'drift-three', 'imu-step'] as const
export type GnssIsolationScenario = typeof gnssIsolationScenarios[number]

export const gnssIsolationCampaign = { seconds: 40, faultAtS: 15, jumpM: [5, 0, 0] as V3, driftMps: [0.3, 0, 0] as V3, accelStepMps2: [1.5, 0, 0] as V3 }

export interface GnssIsolationReport {
  scenario: GnssIsolationScenario
  mode: 'naive' | 'isolated'
  maxErrorAfterFaultM: number
  finalErrorM: number
  /** Seconds from the fault until the faulted receiver was isolated, or null. */
  isolatedAfterS: number | null
  /** Receivers isolated at the end of the run. */
  isolatedAtEnd: string[]
  reinitializations: number
  withheldEpochs: number
  fusedFromFaulted: number
}

export function runGnssIsolationCampaign(scenario: GnssIsolationScenario, mode: 'naive' | 'isolated', seed = 20261221): GnssIsolationReport {
  const { faultAtS } = gnssIsolationCampaign
  const run = simulateInertialRun(seed, gnssIsolationCampaign.seconds)
  const ids = scenario === 'drift-three' ? ['a', 'b', 'c'] : ['a', 'b']
  const faulted = scenario === 'imu-step' || scenario === 'none' ? null : 'b'
  const normal = seededNormal(seed + 17)
  let ekf = createInertialEkf(campaign.noise, run.initial)
  const isolator = createGnssFaultIsolator(ids)
  let fix = 0, maxError = 0, finalError = 0, isolatedAt: number | null = null, reinitializations = 0, withheld = 0, fusedFromFaulted = 0
  for (let k = 1; k <= run.imu.length; k++) {
    const raw = run.imu[k - 1]!, tS = raw.atUs / 1e6, truth = run.truth[k - 1]!
    const imu = scenario === 'imu-step' && tS > faultAtS ? { ...raw, specificForceMps2: raw.specificForceMps2.map((x, i) => x + gnssIsolationCampaign.accelStepMps2[i]!) as V3 } : raw
    if (!ekf.predict(imu).accepted) throw new Error('prediction rejected')
    if (run.gnss[fix]?.capturedAtUs === raw.atUs) {
      fix++
      const { positionVariance, velocityVariance } = run.gnss[0]!.sample
      const epoch = ids.map((receiverId) => {
        const after = Math.max(0, tS - faultAtS)
        const fault = receiverId !== faulted || after === 0 || scenario === 'none' ? [0, 0, 0] : scenario === 'jump' ? gnssIsolationCampaign.jumpM : gnssIsolationCampaign.driftMps.map(x => x * after)
        const sample: InertialGnssSample = {
          positionM: truth.positionM.map((x, i) => x + fault[i]! + Math.sqrt(positionVariance[i]!) * normal()) as V3,
          velocityMps: truth.velocityMps.map((x, i) => x + Math.sqrt(velocityVariance[i]!) * normal()) as V3,
          positionVariance,
          velocityVariance,
        }
        return { receiverId, sample }
      })
      if (mode === 'naive') {
        for (const e of epoch) if (ekf.correctGnss(e.sample).accepted && e.receiverId === faulted && tS > faultAtS) fusedFromFaulted++
      }
      else {
        const decision = isolator.decide(epoch, sample => ekf.testGnss(sample))
        if (faulted && isolatedAt === null && decision.isolated.includes(faulted)) isolatedAt = tS - faultAtS
        if (decision.action === 'withhold') withheld++
        if (decision.action === 'reinitialize') {
          // Reinitialize position and velocity from the consensus, keeping attitude, and widen the
          // bias uncertainty because an inertial fault is the likely cause.
          const state = ekf.state(), sigma = Math.sqrt(positionVariance[0]!)
          ekf = createInertialEkf(campaign.noise, { atUs: raw.atUs, positionM: decision.consensus!.positionM, velocityMps: decision.consensus!.velocityMps, quaternionWxyz: state.quaternionWxyz, gyroBiasRadS: state.gyroBiasRadS, accelBiasMps2: state.accelBiasMps2, sigma: { positionM: sigma, velocityMps: 0.3, attitudeRad: [0.03, 0.03, 0.1], gyroBiasRadS: 0.004, accelBiasMps2: 1 } })
          reinitializations++
        }
        for (const e of decision.fuse) if (ekf.correctGnss(e.sample).accepted && e.receiverId === faulted && tS > faultAtS) fusedFromFaulted++
      }
    }
    const state = ekf.state(), error = Math.hypot(truth.positionM[0] - state.positionM[0]!, truth.positionM[1] - state.positionM[1]!)
    if (tS > faultAtS) maxError = Math.max(maxError, error)
    finalError = error
  }
  return { scenario, mode, maxErrorAfterFaultM: maxError, finalErrorM: finalError, isolatedAfterS: isolatedAt, isolatedAtEnd: isolator.isolated(), reinitializations, withheldEpochs: withheld, fusedFromFaulted }
}

if (import.meta.main) for (const scenario of gnssIsolationScenarios) for (const mode of ['naive', 'isolated'] as const) console.log(JSON.stringify(runGnssIsolationCampaign(scenario, mode)))
