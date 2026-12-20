/**
 * Seeded optical-flow quality and scale campaign for the inertial EKF.
 *
 * The flow fixture's truth and IMU fly 8 m over declared ground with GNSS for 15 s, then flow and
 * range alone. Range is fused throughout. The sensor has a lens scale error, and from 22 s to 30 s it crosses low-texture
 * ground: reported quality falls, flow noise grows and one sample in ten reads zero, as texture-less
 * images do. `naive` fuses every flow sample at the declared variance. `qualified` estimates the
 * scale against the filter's predicted flow during the GNSS segment, without fusing flow there,
 * then divides it out and fuses only what the quality qualifier admits, at its variance.
 */
import type { InertialOpticalFlowModel } from '../../../resources/functions/drone/estimation/inertial-ekf'
import { applyFlowScale, createFlowQualityQualifier, estimateFlowScale } from '../../../resources/functions/drone/estimation/flow-quality'
import { createInertialEkf, predictOpticalFlow } from '../../../resources/functions/drone/estimation/inertial-ekf'
import { campaign, seededNormal } from './inertial-monte-carlo'
import { flowCampaign, flowVariance, simulateFlowRun } from './optical-flow'

const model = flowCampaign.model as InertialOpticalFlowModel

export const flowQualityCampaign = {
  scale: 1.08,
  lowTexture: { fromS: 22, toS: 30, quality: [25, 55] as [number, number], extraSigmaRadS: 0.08, zeroEvery: 10 },
  /** Healthy reported quality, between these bounds. */
  quality: [160, 220] as [number, number],
  calibrateFromS: 3,
}

export interface FlowQualityReport {
  mode: 'naive' | 'qualified'
  scaleEstimate: number | null
  flowAccepted: number
  flowRejected: number
  flowNotAdmitted: number
  finalHorizontalErrorM: number
  /** Largest horizontal error over the filter's own horizontal sigma during the outage. */
  maxNormalizedOutageError: number
}

export function runFlowQualityCampaign(mode: 'naive' | 'qualified', options: { seed?: number, scale?: number, lowTexture?: boolean } = {}): FlowQualityReport {
  const seed = options.seed ?? 11, scale = options.scale ?? flowQualityCampaign.scale, lowTexture = options.lowTexture ?? true
  const run = simulateFlowRun(seed), normal = seededNormal(seed + 101)
  const ekf = createInertialEkf(campaign.noise, run.initial, { opticalFlow: model })
  const qualifier = createFlowQualityQualifier(flowVariance)
  const pairs: { measuredRadS: [number, number], predictedRadS: [number, number] }[] = []
  let estimate: number | null = null, accepted = 0, rejected = 0, notAdmitted = 0, normalized = 0
  const { lowTexture: low } = flowQualityCampaign
  for (let k = 0; k < run.imu.length; k++) {
    const imu = run.imu[k]!, tS = imu.atUs / 1e6
    ekf.predict(imu)
    const fix = run.gnss[k]
    if (fix) ekf.correctGnss(fix)
    const flow = run.flow[k]
    if (flow) {
      ekf.correctRange({ rangeM: flow.rangeM, variance: flowCampaign.rangeSigmaM ** 2 })
      const poor = lowTexture && tS >= low.fromS && tS < low.toS
      const index = Math.round(tS * flowCampaign.flowHz)
      const [qLow, qHigh] = poor ? low.quality : flowQualityCampaign.quality
      const quality = qLow + (qHigh - qLow) * (0.5 + 0.5 * Math.sin(index * 0.7))
      let measured: [number, number] = [scale * flow.flowRadS[0], scale * flow.flowRadS[1]]
      if (poor) measured = index % low.zeroEvery === 0 ? [0, 0] : [measured[0] + low.extraSigmaRadS * normal(), measured[1] + low.extraSigmaRadS * normal()]
      if (mode === 'naive') {
        if (ekf.correctOpticalFlow({ flowRadS: measured, variance: flowVariance }).accepted) accepted++
        else rejected++
      }
      else {
        // While GNSS holds velocity, pair measured flow with the filter's prediction to fit the scale.
        if (fix !== undefined && tS < flowCampaign.gnssLostAtS) {
          // The sensor integrates over its interval, so the prediction uses the gyro averaged over it.
          const interval = run.imu.slice(Math.max(0, k + 1 - flowCampaign.imuHz / flowCampaign.flowHz), k + 1)
          const meanRate = [0, 1, 2].map(i => interval.reduce((sum, sample) => sum + sample.angularRateRadS[i]!, 0) / interval.length) as [number, number, number]
          if (tS >= flowQualityCampaign.calibrateFromS && !poor) pairs.push({ measuredRadS: measured, predictedRadS: predictOpticalFlow(ekf.state(), meanRate, model).flowRadS as [number, number] })
        }
        else estimate ??= estimateFlowScale(pairs)?.scale ?? 1
        const judged = qualifier.qualify({ atMs: Math.round(tS * 1000), quality, flowRadS: measured })
        // Flow is not fused before its scale is calibrated, so calibration sees only GNSS-held velocity.
        if (estimate === null) continue
        if (!judged.admitted) notAdmitted++
        else if (ekf.correctOpticalFlow({ flowRadS: applyFlowScale(measured, estimate), variance: judged.variance! }).accepted) accepted++
        else rejected++
      }
    }
    if (tS > flowCampaign.gnssLostAtS) {
      const state = ekf.state(), truth = run.truth[k]!
      const error = Math.hypot(truth.positionM[0] - state.positionM[0]!, truth.positionM[1] - state.positionM[1]!)
      normalized = Math.max(normalized, error / Math.sqrt(state.covariance[0]! + state.covariance[16]!))
    }
  }
  const state = ekf.state(), truth = run.truth.at(-1)!
  return { mode, scaleEstimate: estimate, flowAccepted: accepted, flowRejected: rejected, flowNotAdmitted: notAdmitted, finalHorizontalErrorM: Math.hypot(truth.positionM[0] - state.positionM[0]!, truth.positionM[1] - state.positionM[1]!), maxNormalizedOutageError: normalized }
}

if (import.meta.main) for (const mode of ['naive', 'qualified'] as const) console.log(JSON.stringify(runFlowQualityCampaign(mode)))
