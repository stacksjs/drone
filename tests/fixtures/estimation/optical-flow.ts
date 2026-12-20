/**
 * Seeded GNSS-denied optical flow fixture for the inertial EKF.
 *
 * Low, gentle flight 8 m over declared flat ground. GNSS is available for the first 15 s and then
 * lost; a downward flow sensor and rangefinder keep reporting at 20 Hz. Truth flow is computed from
 * truth state and the true body rate. The filter compensates rotation with its own noisy gyro, so
 * the declared flow variance includes one gyro sample's white noise.
 */
import type { InertialEkfInitial, InertialGnssSample, InertialImuSample, InertialOpticalFlowModel } from '../../../resources/functions/drone/estimation/inertial-ekf'
import { campaign, seededNormal } from './inertial-monte-carlo'

type V3 = [number, number, number]
type Q = [number, number, number, number]

export const flowCampaign = {
  imuHz: 100,
  gnssHz: 5,
  flowHz: 20,
  seconds: 40,
  gnssLostAtS: 15,
  flowSigmaRadS: 0.015,
  rangeSigmaM: 0.02,
  model: { sensorBodyM: [0.05, 0, 0.08], groundDownM: 0, minimumRangeM: 0.3, maximumRangeM: 30, maximumTiltRad: 0.6 } satisfies InertialOpticalFlowModel,
}

/** Declared flow variance: sensor noise plus one gyro sample used for rotation compensation. */
export const flowVariance = flowCampaign.flowSigmaRadS ** 2 + campaign.noise.gyroDensity ** 2 * flowCampaign.imuHz

const qmul = (a: Q, b: Q): Q => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
  a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
  a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
]
const qexp = (t: V3): Q => {
  const angle = Math.hypot(...t)
  if (angle < 1e-12) return [1, t[0] / 2, t[1] / 2, t[2] / 2]
  const s = Math.sin(angle / 2) / angle
  return [Math.cos(angle / 2), t[0] * s, t[1] * s, t[2] * s]
}
const qnorm = (q: Q): Q => { const l = Math.hypot(...q); return q.map(x => x / l) as Q }
const rotate = (q: Q, v: V3): V3 => { const r = qmul(qmul(q, [0, ...v]), [q[0], -q[1], -q[2], -q[3]]); return [r[1], r[2], r[3]] }
const toBody = (q: Q, v: V3): V3 => rotate([q[0], -q[1], -q[2], -q[3]], v)
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

const rate = (t: number): V3 => [0.06 * Math.sin(0.5 * t), 0.05 * Math.cos(0.4 * t), 0.1 * Math.sin(0.3 * t)]
const accel = (t: number): V3 => [0.6 * Math.cos(0.4 * t), 0.5 * Math.sin(0.3 * t), 0.15 * Math.cos(0.7 * t)]

/** Truth range and flow for the declared sensor, from truth state and the true body rate. */
export function truthFlow(p: V3, v: V3, q: Q, w: V3) {
  const { sensorBodyM: l, groundDownM } = flowCampaign.model
  const height = groundDownM - p[2] - rotate(q, l as V3)[2]
  const c = 1 - 2 * (q[1] * q[1] + q[2] * q[2])
  const range = height / c
  const swept = cross(w, l as V3), rotated = toBody(q, v)
  const vb: V3 = [rotated[0] + swept[0], rotated[1] + swept[1], rotated[2] + swept[2]]
  return { rangeM: range, flowRadS: [vb[1] / range - w[0], -vb[0] / range - w[1]] as [number, number], tilt: Math.acos(c) }
}

export interface SimulatedFlowRun {
  initial: InertialEkfInitial
  imu: InertialImuSample[]
  /** Aligned with imu: GNSS, flow and range due after that IMU sample, or null. */
  gnss: (InertialGnssSample | null)[]
  flow: ({ flowRadS: [number, number], rangeM: number } | null)[]
  truth: { positionM: V3, velocityMps: V3, quaternionWxyz: Q, tilt: number }[]
}

export function simulateFlowRun(seed: number): SimulatedFlowRun {
  const { imuHz, gnssHz, flowHz, seconds, gnssLostAtS, flowSigmaRadS, rangeSigmaM } = flowCampaign
  const { noise, gnss, initialSigma: s } = campaign
  const dt = 1 / imuHz, steps = seconds * imuHz
  const normal = seededNormal(seed)
  const draw = (sigma: number): number => sigma * normal()
  const p: V3 = [0, 0, -8], v: V3 = [1.5, 0, 0]
  let q: Q = qnorm([0.98, 0.03, -0.02, 0.19])
  const bg: V3 = [draw(s.gyroBiasRadS), draw(s.gyroBiasRadS), draw(s.gyroBiasRadS)]
  const ba: V3 = [draw(s.accelBiasMps2), draw(s.accelBiasMps2), draw(s.accelBiasMps2)]
  const attitude0: V3 = [draw(s.attitudeRad[0]), draw(s.attitudeRad[1]), draw(s.attitudeRad[2])]
  const initial: InertialEkfInitial = {
    atUs: 0,
    positionM: p.map(x => x + draw(s.positionM)) as V3,
    velocityMps: v.map(x => x + draw(s.velocityMps)) as V3,
    quaternionWxyz: qnorm(qmul(q, qexp(attitude0.map(x => -x) as V3))),
    sigma: s,
  }
  const run: SimulatedFlowRun = { initial, imu: [], gnss: [], flow: [], truth: [] }
  for (let k = 1; k <= steps; k++) {
    const t0 = (k - 1) * dt
    const w = rate(t0), a = accel(t0)
    const force = toBody(q, [a[0], a[1], a[2] - 9.80665])
    const gyro = w.map((x, i) => x + bg[i]! + noise.gyroDensity / Math.sqrt(dt) * normal()) as V3
    const specific = force.map((x, i) => x + ba[i]! + noise.accelDensity / Math.sqrt(dt) * normal()) as V3
    for (let i = 0; i < 3; i++) {
      p[i] = p[i]! + v[i]! * dt + 0.5 * a[i]! * dt * dt
      v[i] = v[i]! + a[i]! * dt
      bg[i] = bg[i]! + noise.gyroBiasWalk * Math.sqrt(dt) * normal()
      ba[i] = ba[i]! + noise.accelBiasWalk * Math.sqrt(dt) * normal()
    }
    q = qnorm(qmul(q, qexp(w.map(x => x * dt) as V3)))
    const atUs = Math.round(k * dt * 1e6)
    run.imu.push({ atUs, angularRateRadS: gyro, specificForceMps2: specific })
    const truth = truthFlow(p, v, q, w)
    run.truth.push({ positionM: [...p], velocityMps: [...v], quaternionWxyz: [...q], tilt: truth.tilt })
    run.gnss.push(k % (imuHz / gnssHz) === 0 && atUs < gnssLostAtS * 1e6
      ? {
          positionM: p.map((x, i) => x + gnss.positionSigmaM[i]! * normal()) as V3,
          velocityMps: v.map((x, i) => x + gnss.velocitySigmaMps[i]! * normal()) as V3,
          positionVariance: gnss.positionSigmaM.map(x => x * x) as V3,
          velocityVariance: gnss.velocitySigmaMps.map(x => x * x) as V3,
        }
      : null)
    run.flow.push(k % (imuHz / flowHz) === 0
      ? { flowRadS: [truth.flowRadS[0] + flowSigmaRadS * normal(), truth.flowRadS[1] + flowSigmaRadS * normal()], rangeM: truth.rangeM + rangeSigmaM * normal() }
      : null)
  }
  return run
}
