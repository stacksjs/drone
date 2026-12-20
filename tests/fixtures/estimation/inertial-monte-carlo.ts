/**
 * Seeded Monte Carlo consistency campaign for the inertial EKF.
 *
 * The truth generator below owns its quaternion arithmetic and never reads filter internals.
 * Truth biases follow the declared random walks; IMU and GNSS noise follow the declared densities.
 * Run directly to print the report: `bun tests/fixtures/estimation/inertial-monte-carlo.ts`.
 */
import type { InertialEkfInitial, InertialEkfNoise, InertialGnssSample, InertialImuSample } from '../../../resources/functions/drone/estimation/inertial-ekf'
import { attitudeError, createInertialEkf, mahalanobis } from '../../../resources/functions/drone/estimation/inertial-ekf'

type V3 = [number, number, number]
type Q = [number, number, number, number]

export const campaign = {
  imuHz: 100,
  gnssHz: 5,
  seconds: 40,
  noise: { gyroDensity: 0.003, accelDensity: 0.03, gyroBiasWalk: 0.0002, accelBiasWalk: 0.002 } satisfies InertialEkfNoise,
  gnss: { positionSigmaM: [0.6, 0.6, 1.2] as V3, velocitySigmaMps: [0.08, 0.08, 0.12] as V3 },
  initialSigma: { positionM: 1, velocityMps: 0.3, attitudeRad: [0.03, 0.03, 0.3] as V3, gyroBiasRadS: 0.004, accelBiasMps2: 0.06 },
}

export function seededNormal(seed: number) {
  let state = seed >>> 0
  const uniform = () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return () => {
    const u = Math.max(uniform(), 1e-12), w = uniform()
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * w)
  }
}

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
/** Rotate a NED vector into the body frame with the conjugate rotation. */
const toBody = (q: Q, v: V3): V3 => {
  const c: Q = [q[0], -q[1], -q[2], -q[3]]
  const r = qmul(qmul(c, [0, ...v]), q)
  return [r[1], r[2], r[3]]
}

/** Smooth angular rate (body, rad/s) and NED acceleration (m/s^2) that keep every state observable. */
const rate = (t: number): V3 => [0.25 * Math.sin(0.5 * t), 0.2 * Math.cos(0.4 * t), 0.3 * Math.sin(0.3 * t + 0.4)]
const accel = (t: number): V3 => [1.4 * Math.sin(0.7 * t), 1.1 * Math.cos(0.5 * t), 0.35 * Math.sin(0.9 * t)]

export interface MonteCarloReport {
  model: string
  runs: number
  seed: number
  checkpointsS: number[]
  /** Average NEES across runs at each checkpoint (15 dof). */
  averageNees: number[]
  /** Time-averaged NEES over all checkpoints and runs. */
  anees: number
  /** Average NIS of accepted GNSS updates (6 dof). */
  averageNis: number
  gnssAccepted: number
  gnssRejected: number
  finalRmse: { positionM: number, velocityMps: number, attitudeRad: number, yawRad: number, gyroBiasRadS: number, accelBiasMps2: number }
}

export interface SimulatedInertialRun {
  initial: InertialEkfInitial
  imu: InertialImuSample[]
  /** GNSS samples with their true capture epoch, in capture order. */
  gnss: { capturedAtUs: number, sample: InertialGnssSample }[]
  /** Truth after each IMU sample, aligned with `imu`. */
  truth: { positionM: V3, velocityMps: V3, quaternionWxyz: Q, gyroBiasRadS: V3, accelBiasMps2: V3, angularRateRadS: V3, specificForceMps2: V3 }[]
}

/**
 * Optional calibration manoeuvre: extra body rate amplitude * sin(2 pi f t + phase_i) on each axis
 * between `fromS` and `untilS`, faded in and out over one period. It changes truth only, never the
 * noise draws, so runs without it are unchanged.
 */
export interface InertialExcitation { amplitudeRadS: number, frequencyHz: number, fromS: number, untilS: number }

const excitationRate = (t: number, e: InertialExcitation | undefined): V3 => {
  if (!e || t < e.fromS || t > e.untilS) return [0, 0, 0]
  const period = 1 / e.frequencyHz, fade = Math.min(1, (t - e.fromS) / period, (e.untilS - t) / period)
  return [0, 2.1, 4.2].map(phase => fade * e.amplitudeRadS * Math.sin(2 * Math.PI * e.frequencyHz * t + phase)) as V3
}

/** One seeded run. Draw order is fixed so recorded reports stay reproducible. */
export function simulateInertialRun(seed: number, seconds: number = campaign.seconds, excitation?: InertialExcitation): SimulatedInertialRun {
  const { imuHz, gnssHz, noise, gnss, initialSigma: s } = campaign
  const dt = 1 / imuHz, steps = seconds * imuHz, gnssEvery = imuHz / gnssHz
  const normal = seededNormal(seed)
  const draw = (sigma: number): number => sigma * normal()
  const p: V3 = [0, 0, -20], v: V3 = [2, 0, 0]
  let q: Q = qnorm([0.98, 0.05, -0.04, 0.19])
  const bg: V3 = [draw(s.gyroBiasRadS), draw(s.gyroBiasRadS), draw(s.gyroBiasRadS)]
  const ba: V3 = [draw(s.accelBiasMps2), draw(s.accelBiasMps2), draw(s.accelBiasMps2)]
  const attitude0: V3 = [draw(s.attitudeRad[0]), draw(s.attitudeRad[1]), draw(s.attitudeRad[2])]
  const initial: InertialEkfInitial = {
    atUs: 0,
    positionM: p.map(x => x + draw(s.positionM)) as V3,
    velocityMps: v.map(x => x + draw(s.velocityMps)) as V3,
    // estimate * exp(attitude0) = truth, so the initial error is exactly the drawn one.
    quaternionWxyz: qnorm(qmul(q, qexp(attitude0.map(x => -x) as V3))),
    sigma: s,
  }
  const run: SimulatedInertialRun = { initial, imu: [], gnss: [], truth: [] }
  for (let k = 1; k <= steps; k++) {
    const t0 = (k - 1) * dt
    const extra = excitationRate(t0, excitation)
    const w = rate(t0).map((x, i) => x + extra[i]!) as V3, a = accel(t0)
    // IMU measures the interval it integrates (zero-order hold, same as the filter's convention).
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
    run.truth.push({ positionM: [...p], velocityMps: [...v], quaternionWxyz: [...q], gyroBiasRadS: [...bg], accelBiasMps2: [...ba], angularRateRadS: [...w], specificForceMps2: [...force] })
    if (k % gnssEvery === 0) {
      run.gnss.push({
        capturedAtUs: atUs,
        sample: {
          positionM: p.map((x, i) => x + gnss.positionSigmaM[i]! * normal()) as V3,
          velocityMps: v.map((x, i) => x + gnss.velocitySigmaMps[i]! * normal()) as V3,
          positionVariance: gnss.positionSigmaM.map(x => x * x) as V3,
          velocityVariance: gnss.velocitySigmaMps.map(x => x * x) as V3,
        },
      })
    }
  }
  return run
}

export function runInertialMonteCarlo(runs: number, seed = 20261219): MonteCarloReport {
  const { imuHz, seconds, noise } = campaign
  const steps = seconds * imuHz
  const checkpoints = Array.from({ length: seconds }, (_, i) => (i + 1) * imuHz)
  const sums = checkpoints.map(() => 0)
  let nisSum = 0, accepted = 0, rejected = 0
  const sq = { positionM: 0, velocityMps: 0, attitudeRad: 0, yawRad: 0, gyroBiasRadS: 0, accelBiasMps2: 0 }
  for (let index = 0; index < runs; index++) {
    const run = simulateInertialRun(seed + index * 7919, seconds)
    const ekf = createInertialEkf(noise, run.initial)
    let checkpoint = 0, fix = 0
    for (let k = 1; k <= steps; k++) {
      const sample = run.imu[k - 1]!
      const predicted = ekf.predict(sample)
      if (!predicted.accepted) throw new Error(`Prediction rejected: ${predicted.reason}`)
      if (run.gnss[fix]?.capturedAtUs === sample.atUs) {
        const result = ekf.correctGnss(run.gnss[fix++]!.sample)
        if (result.accepted) { accepted++; nisSum += result.nis }
        else rejected++
      }
      if (k === checkpoints[checkpoint]) {
        const state = ekf.state(), truth = run.truth[k - 1]!
        const error = [
          ...truth.positionM.map((x, i) => x - state.positionM[i]!),
          ...truth.velocityMps.map((x, i) => x - state.velocityMps[i]!),
          ...attitudeError(state.quaternionWxyz, truth.quaternionWxyz),
          ...truth.gyroBiasRadS.map((x, i) => x - state.gyroBiasRadS[i]!),
          ...truth.accelBiasMps2.map((x, i) => x - state.accelBiasMps2[i]!),
        ]
        const nees = mahalanobis(state.covariance, error)
        if (nees === null) throw new Error('Covariance lost positive definiteness')
        sums[checkpoint]! += nees
        if (k === steps) {
          const norm2 = (from: number) => error.slice(from, from + 3).reduce((sum, x) => sum + x * x, 0)
          sq.positionM += norm2(0); sq.velocityMps += norm2(3); sq.attitudeRad += norm2(6)
          sq.gyroBiasRadS += norm2(9); sq.accelBiasMps2 += norm2(12)
          const dy = yaw(truth.quaternionWxyz) - yaw(state.quaternionWxyz)
          sq.yawRad += Math.atan2(Math.sin(dy), Math.cos(dy)) ** 2
        }
        checkpoint++
      }
    }
  }
  const averageNees = sums.map(x => x / runs)
  const rms = (x: number) => Math.sqrt(x / runs)
  return {
    model: 'inertial-ekf-v1',
    runs,
    seed,
    checkpointsS: checkpoints.map(k => k / imuHz),
    averageNees,
    anees: averageNees.reduce((a, b) => a + b, 0) / averageNees.length,
    averageNis: nisSum / Math.max(1, accepted),
    gnssAccepted: accepted,
    gnssRejected: rejected,
    finalRmse: { positionM: rms(sq.positionM), velocityMps: rms(sq.velocityMps), attitudeRad: rms(sq.attitudeRad), yawRad: rms(sq.yawRad), gyroBiasRadS: rms(sq.gyroBiasRadS), accelBiasMps2: rms(sq.accelBiasMps2) },
  }
}

export const yaw = (x: Q) => Math.atan2(2 * (x[0] * x[3] + x[1] * x[2]), 1 - 2 * (x[2] * x[2] + x[3] * x[3]))

/** Wilson-Hilferty chi-square quantile for z standard normal deviations. */
export function chiSquareQuantile(dof: number, z: number) {
  const h = 2 / (9 * dof)
  return dof * (1 - h + z * Math.sqrt(h)) ** 3
}

if (import.meta.main) {
  const started = performance.now()
  const report = runInertialMonteCarlo(Number(process.argv[2] ?? 30))
  console.log(JSON.stringify({ ...report, elapsedMs: Math.round(performance.now() - started) }, null, 2))
}
