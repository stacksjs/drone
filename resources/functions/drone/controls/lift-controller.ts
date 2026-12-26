import type { SimulationMath } from '../estimation/simulation-math'
import { simulationLength } from '../estimation/simulation-math'
import type { EstimatorSnapshot } from '../estimation/estimator'
import type { SensorVector } from '../sensors/types'
import type { Motors, Wrench } from './model'
import { multiplyQuaternion, normalizeQuaternion, quaternionFromTilt } from '../estimation/frames'
import { rotateBodyToNed } from './physics'
import { createBoundedPid } from './pid'
import { clampControl, validVector } from './model'
export interface SimulatedControlInput {
  kind: 'simulation'
  enabled: boolean
  nowMs: number
  estimate: EstimatorSnapshot
  angularRateRadS: SensorVector
  rateCapturedAtMs: number
  /** Optional reference velocity and acceleration, NED, fed forward around the position and velocity loops. */
  target: { positionM: SensorVector, yawRad: number, issuedAtMs: number, velocityMps?: SensorVector, accelerationMps2?: SensorVector }
}
/** Declared lift cascade gains. Rate gains are per unit rate scale; index 2 is yaw. */
export const liftControlGains = Object.freeze({
  velocity: Object.freeze({ kp: 1.6, ki: 0.25, kd: 0, integralLimit: 1.5, outputLimit: 3, derivativeTauS: 0.03, trackingGain: 1 }),
  /**
   * The down axis carries the hover-thrust error of a mass or thrust mismatch in its integral, so its
   * integral may use the whole recorded 3 m/s² output, about 31% of gravity. Horizontal axes keep 1.5.
   */
  verticalVelocity: Object.freeze({ kp: 1.6, ki: 0.25, kd: 0, integralLimit: 3, outputLimit: 3, derivativeTauS: 0.03, trackingGain: 1 }),
  rate: Object.freeze([0, 1, 2].map(i => Object.freeze({ kp: i === 2 ? 0.08 : 0.12, ki: i === 2 ? 0.04 : 0.08, kd: i === 2 ? 0.001 : 0.002, integralLimit: 0.12, outputLimit: i === 2 ? 0.25 : 0.6, derivativeTauS: 0.03, trackingGain: 4 }))),
  /** Desired body rate per unit quaternion error vector component, rad/s. */
  attitude: 8,
  controlPeriodS: 0.02,
})
/**
 * Observation freshness. A position fix older than `fixAgeMs` is accepted only as a bounded coast on the
 * estimator's prediction: no longer than `coastMs`, and only while every axis' position standard deviation
 * stays within `coastSigmaM`. Beyond either bound the controller inhibits and latches as before.
 */
export const liftObservationLimits = Object.freeze({ attitudeAgeMs: 60, predictionAgeMs: 40, fixAgeMs: 200, coastMs: 1000, coastSigmaM: 1 })
interface LiftProfile { massKg: number, gravityMps2: number, rateScale: SensorVector, attitudeControl: 'quaternion-error-v1' | 'thrust-heading-v2' | 'geometric-so3-v1' | 'lqr-v1' | 'mpc-v1', /** Per-axis state feedback on [torque model, rate, angle, angle integral] with the torque model's time constant, for `lqr-v1` and `mpc-v1`. `integralGain` bounds the integral by the rate loop's integral limit. */ stateFeedback?: { command(axis: number, state: readonly [number, number, number, number]): number, integralGain: readonly number[], motorTimeConstantS: number, reset?: () => void }, /** Body inertia for the geometric variant's gyroscopic feedforward. */ inertiaKgM2?: SensorVector, allocate(wrench: Wrench, previous: Motors, dtS: number): { motorsN: Motors, achieved: Wrench, limited: boolean }, thrustTracking?: boolean, disturbanceObserver?: DisturbanceObserverProfile, /** Declared identification excitation added to the rate setpoint. */ rateExcitation?: (nowMs: number) => SensorVector, /** Scheduled mass for thrust and per-axis rate output scale, from a declared vehicle state such as an attached payload. */ gainSchedule?: (nowMs: number) => { massKg: number, rateScale: SensorVector, torqueTrimNm?: SensorVector } }
/**
 * Rate-loop disturbance observer. Each step it compares inertia times the measured change in body rate
 * with the torque that acted while those rates were captured: allocated torque through a first-order
 * motor model, looked up at the rate capture time so sensor delay does not read as disturbance. The
 * difference, through a first-order low-pass at `cutoffHz`, estimates external torque, which the next
 * command cancels within `limitNm` per axis. Gyroscopic coupling and model error also land in the estimate.
 */
export interface DisturbanceObserverProfile { inertiaKgM2: SensorVector, cutoffHz: number, limitNm: number, motorTimeConstantS: number }
function acceptableFixAge(ageMs: number, covariance: readonly { positionM2: number }[] | undefined) {
  if (ageMs <= liftObservationLimits.fixAgeMs) return true
  return ageMs <= liftObservationLimits.coastMs && Array.isArray(covariance) && covariance.length === 3
    && covariance.every(block => Number.isFinite(block.positionM2) && block.positionM2 >= 0 && block.positionM2 <= liftObservationLimits.coastSigmaM ** 2)
}
/** Small-angle match of `liftControlGains.attitude` for the SO(3) error, which is twice the quaternion vector part. */
export const geometricAttitudeGain = liftControlGains.attitude / 2
/** Body-to-NED rotation matrix of a unit quaternion, rows by NED axis. */
function rotationMatrix([w, x, y, z]: readonly number[]): number[][] {
  return [
    [1 - 2 * (y! * y! + z! * z!), 2 * (x! * y! - w! * z!), 2 * (x! * z! + w! * y!)],
    [2 * (x! * y! + w! * z!), 1 - 2 * (x! * x! + z! * z!), 2 * (y! * z! - w! * x!)],
    [2 * (x! * z! - w! * y!), 2 * (y! * z! + w! * x!), 1 - 2 * (x! * x! + y! * y!)],
  ]
}
/** Body-frame SO(3) attitude error vee(Rd^T R - R^T Rd) / 2 of the current attitude against the desired one. */
export function so3AttitudeError(current: readonly number[], desired: readonly number[]): SensorVector {
  const r = rotationMatrix(normalizeQuaternion(current as [number, number, number, number])), d = rotationMatrix(normalizeQuaternion(desired as [number, number, number, number]))
  const e = (i: number, j: number) => [0, 1, 2].reduce((sum, k) => sum + d[k]![i]! * r[k]![j]! - r[k]![i]! * d[k]![j]!, 0)
  return [e(2, 1) / 2, e(0, 2) / 2, e(1, 0) / 2]
}
/** Half-angle vectors for roll and pitch, in the existing roll-then-pitch convention.
 * Positive vertical thrust keeps both half angles away from the antipodal case. */
export function scaledTilt(ax: number, ay: number, vertical: number) {
  if (!(vertical > 0)) throw new RangeError('Positive vertical thrust required')
  const pitchLength = simulationLength([ax, vertical], 'scaled-tilt-v1')
  const rollLength = simulationLength([ay, pitchLength], 'scaled-tilt-v1')
  return normalizeQuaternion(multiplyQuaternion([pitchLength + vertical, 0, -ax, 0], [rollLength + pitchLength, ay, 0, 0]), 'scaled-tilt-v1')
}

/** Shared simulated lift cascade. Vehicle wrappers own mass, tuning and allocation. */
export function createSimulatedLiftController(options: { simulationMath?: SimulationMath, headingAlignment: 'initial-simulation-north', horizontalSpeedLimitMps?: number }, profile: LiftProfile) {
  const math = options.simulationMath
  if (options.headingAlignment !== 'initial-simulation-north') throw new TypeError('An explicit simulation heading alignment is required')
  const horizontalSpeedLimitMps = options.horizontalSpeedLimitMps ?? 3
  if (!Number.isFinite(horizontalSpeedLimitMps) || horizontalSpeedLimitMps <= 0 || horizontalSpeedLimitMps > 3) throw new RangeError('Invalid simulated horizontal speed limit')
  const model = { massKg: profile.massKg, gravityMps2: profile.gravityMps2 }, allocate = profile.allocate, attitudeControl = profile.attitudeControl, thrustTracking = profile.thrustTracking === true
  const rateScale = Array.isArray(profile.rateScale) ? [...profile.rateScale] : []
  if (!Number.isFinite(model.massKg) || model.massKg <= 0 || !Number.isFinite(model.gravityMps2) || model.gravityMps2 <= 0 || !validVector(rateScale) || rateScale.some(n => n <= 0) || !['quaternion-error-v1', 'thrust-heading-v2', 'geometric-so3-v1', 'lqr-v1', 'mpc-v1'].includes(attitudeControl) || ((attitudeControl === 'lqr-v1' || attitudeControl === 'mpc-v1') && (!profile.stateFeedback || typeof profile.stateFeedback.command !== 'function' || profile.stateFeedback.integralGain.length !== 3 || !profile.stateFeedback.integralGain.every(n => Number.isFinite(n) && n >= 0) || !(profile.stateFeedback.motorTimeConstantS > 0 && profile.stateFeedback.motorTimeConstantS <= 0.5) || profile.rateExcitation !== undefined || profile.disturbanceObserver !== undefined)) || (attitudeControl === 'geometric-so3-v1' && (!validVector(profile.inertiaKgM2 ?? []) || profile.inertiaKgM2!.some(n => n <= 0))) || typeof allocate !== 'function') throw new RangeError('Invalid simulated lift profile')
  const velocityPid = [0, 1, 2].map(i => createBoundedPid({ ...(i === 2 ? liftControlGains.verticalVelocity : liftControlGains.velocity) }))
  const ratePid = [0, 1, 2].map((i) => {
    const g = liftControlGains.rate[i]!, scale = rateScale[i]!
    return createBoundedPid({ kp: g.kp * scale, ki: g.ki * scale, kd: g.kd * scale, integralLimit: g.integralLimit * scale, outputLimit: g.outputLimit * scale, derivativeTauS: g.derivativeTauS, trackingGain: g.trackingGain })
  })
  let previous: Motors = [0, 0, 0, 0], lastClockMs: number | null = null, lastNow: number | null = null, fault: string | null = null
  let reference: { bootId: bigint, resets: EstimatorSnapshot['resets'], origin: { latitudeDeg: number, longitudeDeg: number, ellipsoidHeightM: number } } | null = null
  const observer = profile.disturbanceObserver
  if (observer !== undefined && (!validVector(observer.inertiaKgM2) || observer.inertiaKgM2.some(n => n <= 0) || !Number.isFinite(observer.cutoffHz) || observer.cutoffHz < 0.2 || observer.cutoffHz > 10 || !Number.isFinite(observer.limitNm) || observer.limitNm <= 0 || observer.limitNm > 0.5 || !Number.isFinite(observer.motorTimeConstantS) || observer.motorTimeConstantS <= 0 || observer.motorTimeConstantS > 0.5)) throw new RangeError('Invalid disturbance observer')
  const lqrTorque: SensorVector = [0, 0, 0], lqrIntegral: SensorVector = [0, 0, 0]
  let observedRate: SensorVector | null = null, observedAtMs = 0, motorTorque: SensorVector = [0, 0, 0], disturbance: SensorVector = [0, 0, 0]
  const torqueHistory: { atMs: number, torqueNm: SensorVector }[] = []
  /** Modeled motor torque in effect at a time; the history spans the last 200 ms. */
  const torqueAt = (atMs: number) => torqueHistory.findLast(entry => entry.atMs <= atMs)?.torqueNm ?? torqueHistory[0]?.torqueNm ?? [0, 0, 0]
  function clear() {
    for (const pid of [...velocityPid, ...ratePid]) pid.reset()
    previous = [0, 0, 0, 0]
    observedRate = null
    motorTorque = [0, 0, 0]
    disturbance = [0, 0, 0]
    lqrTorque[0] = 0; lqrTorque[1] = 0; lqrTorque[2] = 0
    lqrIntegral[0] = 0; lqrIntegral[1] = 0; lqrIntegral[2] = 0
    profile.stateFeedback?.reset?.()
    torqueHistory.length = 0
  }
  function inhibit(reason: string, latch = reference !== null) {
    if (latch) fault = reason
    clear()
    return { kind: 'simulated-control' as const, atMs: lastClockMs, inhibited: true, reason, physicalFlightEnabled: false as const, boardOutputsInhibited: true as const, motorsN: [...previous] as Motors, limited: false, desiredVelocityMps: null, desiredAccelerationMps2: null, desiredRatesRadS: null, desiredWrench: null, achievedWrench: null, integrals: { velocity: velocityPid.map(p => p.state().integral), rate: ratePid.map(p => p.state().integral) } }
  }
  const resetKeys = ['attitude', 'position', 'boot', 'manual', 'clock'] as const
  const validResets = (resets: unknown): resets is EstimatorSnapshot['resets'] =>
    !!resets && typeof resets === 'object' && resetKeys.every(k => Object.hasOwn(resets, k) && Number.isInteger((resets as Record<string, unknown>)[k]) && ((resets as Record<string, unknown>)[k] as number) >= 0)
  return {
    reset() { clear(); lastClockMs = null; lastNow = null; reference = null; fault = null },
    step(input: SimulatedControlInput) {
      if (input.kind !== 'simulation') return inhibit('simulation-only', true)
      const now = input.nowMs
      if (!Number.isFinite(now) || (lastClockMs !== null && now <= lastClockMs)) return inhibit('control-clock-discontinuity', true)
      lastClockMs = now
      if (!input.enabled) { lastNow = null; reference = null; fault = null; return inhibit('disabled', false) }
      const dt = lastNow === null ? 0.02 : (now - lastNow) / 1000
      lastNow = now
      if (fault) return inhibit(fault, true)
      if (dt < 0.005 || dt > 0.04) return inhibit('control-schedule-gap', true)
      const e = input.estimate, attitude = e?.attitude, position = e?.localPosition, target = input.target
      if (!e || typeof e.bootId !== 'bigint' || e.bootId <= 0n || !validResets(e.resets) || e.evidence !== 'fixture' || e.physicalFlightEnabled !== false || !e.health.tilt || !e.health.localPosition || !attitude || !position) return inhibit('estimator-unhealthy')
      if (!Number.isFinite(e.nowMs) || Math.abs(e.nowMs - now) > 1e-6 || attitude.capturedAtMs === null || !Number.isFinite(attitude.capturedAtMs) || attitude.capturedAtMs > now || now - attitude.capturedAtMs > liftObservationLimits.attitudeAgeMs
        || position.capturedAtMs === null || !Number.isFinite(position.capturedAtMs) || !Number.isFinite(position.predictedToMs) || position.predictedToMs > now || now - position.predictedToMs > liftObservationLimits.predictionAgeMs || position.capturedAtMs > now || !acceptableFixAge(now - position.capturedAtMs, position.covarianceBlocks) || !Number.isFinite(input.rateCapturedAtMs) || input.rateCapturedAtMs > now || now - input.rateCapturedAtMs > liftObservationLimits.attitudeAgeMs) return inhibit('stale-control-observation')
      if (attitude.reference !== 'GRAVITY_ALIGNED_RELATIVE_YAW' || position.frame !== 'LOCAL_NED' || position.altitudeDatum !== 'WGS84_ELLIPSOID' || !validVector(position.positionM) || !validVector(position.velocityMps) || !validVector(input.angularRateRadS)
        || !position.origin || ![position.origin.latitudeDeg, position.origin.longitudeDeg, position.origin.ellipsoidHeightM].every(Number.isFinite) || Math.hypot(...input.angularRateRadS) > 35 || attitude.quaternionWxyz.length !== 4 || !attitude.quaternionWxyz.every(Number.isFinite) || Math.abs(Math.hypot(...attitude.quaternionWxyz) - 1) > 1e-6) return inhibit('invalid-control-frame-or-values')
      if (Math.abs(input.rateCapturedAtMs - attitude.capturedAtMs) > 1e-6) return inhibit('unmatched-rate-epoch')
      if (!target || !validVector(target.positionM) || Math.hypot(...target.positionM) > 100 || !Number.isFinite(target.yawRad) || Math.abs(target.yawRad) > Math.PI || !Number.isFinite(target.issuedAtMs) || target.issuedAtMs > now || now - target.issuedAtMs > 200
        || (target.velocityMps !== undefined && (!validVector(target.velocityMps) || Math.hypot(...target.velocityMps) > 5))
        || (target.accelerationMps2 !== undefined && (!validVector(target.accelerationMps2) || Math.hypot(...target.accelerationMps2) > 5))) return inhibit('invalid-or-stale-target')
      if (reference !== null && (
        reference.bootId !== e.bootId
        || reference.resets.attitude !== e.resets.attitude
        || reference.resets.position !== e.resets.position
        || reference.resets.boot !== e.resets.boot
        || reference.resets.manual !== e.resets.manual
        || reference.resets.clock !== e.resets.clock
        || reference.origin.latitudeDeg !== position.origin.latitudeDeg
        || reference.origin.longitudeDeg !== position.origin.longitudeDeg
        || reference.origin.ellipsoidHeightM !== position.origin.ellipsoidHeightM
      )) return inhibit('estimator-reference-reset', true)
      if (reference === null) {
        reference = {
          bootId: e.bootId,
          resets: { ...e.resets },
          origin: { latitudeDeg: position.origin.latitudeDeg, longitudeDeg: position.origin.longitudeDeg, ellipsoidHeightM: position.origin.ellipsoidHeightM },
        }
      }
      const velocity = target.positionM.map((n, i) => n - position.positionM[i]!) as SensorVector
      if (target.velocityMps) for (let i = 0; i < 3; i++) velocity[i]! += target.velocityMps[i]!
      const horizontal = simulationLength([velocity[0], velocity[1]], math)
      if (horizontal > horizontalSpeedLimitMps) { velocity[0] *= horizontalSpeedLimitMps / horizontal; velocity[1] *= horizontalSpeedLimitMps / horizontal }
      velocity[2] = clampControl(velocity[2], 2)
      const acceleration = velocity.map((n, i) => velocityPid[i]!.step(n - position.velocityMps[i]!, position.velocityMps[i]!, dt)) as SensorVector
      if (target.accelerationMps2) for (let i = 0; i < 3; i++) acceleration[i]! += target.accelerationMps2[i]!
      const beforeLimit = [...acceleration]
      const maxDownAcceleration = Math.max(0, model.gravityMps2 - 1)
      if (acceleration[2] > maxDownAcceleration) acceleration[2] = maxDownAcceleration
      const horizontalAcceleration = simulationLength([acceleration[0], acceleration[1]], math), tiltBound = Math.max(0, Math.tan(25 * Math.PI / 180) * (model.gravityMps2 - acceleration[2]))
      if (horizontalAcceleration > Math.min(3, tiltBound)) {
        const scale = Math.min(3, tiltBound) / horizontalAcceleration
        acceleration[0] *= scale; acceleration[1] *= scale
      }
      for (let i = 0; i < 3; i++) velocityPid[i]!.track(acceleration[i]! - beforeLimit[i]!, dt)
      const yaw = target.yawRad, ax = Math.cos(yaw) * acceleration[0] + Math.sin(yaw) * acceleration[1], ay = -Math.sin(yaw) * acceleration[0] + Math.cos(yaw) * acceleration[1]
      const vertical = model.gravityMps2 - acceleration[2]
      const desired = multiplyQuaternion([Math.cos(yaw / 2), 0, 0, Math.sin(yaw / 2)], math ? scaledTilt(ax, ay, vertical) : quaternionFromTilt(Math.atan2(ay, Math.hypot(ax, vertical)), Math.atan2(-ax, vertical)))
      let rates: SensorVector
      let lqrAngle: SensorVector | null = null
      if (attitudeControl === 'lqr-v1' || attitudeControl === 'mpc-v1') {
        // Angle of the body from the goal per axis: twice the quaternion error vector, sign-normalized.
        const q = attitude.quaternionWxyz, error = multiplyQuaternion([q[0], -q[1], -q[2], -q[3]], desired)
        lqrAngle = error.slice(1).map(n => -2 * n * (error[0] < 0 ? -1 : 1)) as SensorVector
        rates = [0, 0, 0]
      }
      else if (attitudeControl === 'quaternion-error-v1') {
        // Preserve the original quad model's deterministic recording profile.
        const q = attitude.quaternionWxyz
        const error = multiplyQuaternion([q[0], -q[1], -q[2], -q[3]], desired)
        rates = error.slice(1).map((n, i) => clampControl(liftControlGains.attitude * n * (error[0] < 0 ? -1 : 1), i === 2 ? 1.5 : 3)) as SensorVector
      }
      else if (attitudeControl === 'geometric-so3-v1') {
        // Lee, Leok and McClamroch (2010): e_R = vee(Rd^T R - R^T Rd) / 2 in the body frame, which is
        // sin(angle) times the axis, so the gain is half the quaternion law's to match it at small angles.
        rates = so3AttitudeError(attitude.quaternionWxyz, desired).map((n, i) => clampControl(-geometricAttitudeGain * n, i === 2 ? 1.5 : 3)) as SensorVector
      }
      else {
        const q = normalizeQuaternion(attitude.quaternionWxyz)
        // First align the thrust direction without twisting about it. An
        // unattainable yaw goal must not rotate the position correction.
        const from = rotateBodyToNed(q, [0, 0, 1]), to = rotateBodyToNed(desired, [0, 0, 1])
        const dot = Math.max(-1, Math.min(1, from.reduce((sum, n, i) => sum + n * to[i]!, 0)))
        if (1 + dot <= 1e-8) return inhibit('antipodal-thrust-direction')
        const alignment = normalizeQuaternion([1 + dot, from[1] * to[2] - from[2] * to[1], from[2] * to[0] - from[0] * to[2], from[0] * to[1] - from[1] * to[0]])
        const reduced = normalizeQuaternion(multiplyQuaternion(alignment, q))
        const tiltError = multiplyQuaternion([q[0], -q[1], -q[2], -q[3]], reduced)
        const yawError = multiplyQuaternion([reduced[0], -reduced[1], -reduced[2], -reduced[3]], desired)
        const correction = [tiltError[1] * (tiltError[0] < 0 ? -1 : 1), tiltError[2] * (tiltError[0] < 0 ? -1 : 1), yawError[3] * (yawError[0] < 0 ? -1 : 1)]
        rates = correction.map((n, i) => clampControl(liftControlGains.attitude * n, i === 2 ? 1.5 : 3)) as SensorVector
      }
      if (profile.rateExcitation) {
        const excitation = profile.rateExcitation(now)
        if (!validVector(excitation) || excitation.some(n => Math.abs(n) > 1)) return inhibit('invalid-rate-excitation')
        rates = rates.map((n, i) => n + excitation[i]!) as SensorVector
      }
      const scheduled = profile.gainSchedule ? profile.gainSchedule(now) : null
      if (scheduled && (!Number.isFinite(scheduled.massKg) || scheduled.massKg < 0.5 * model.massKg || scheduled.massKg > 2 * model.massKg || !validVector(scheduled.rateScale) || scheduled.rateScale.some(n => n < 0.5 || n > 2) || (scheduled.torqueTrimNm !== undefined && (!validVector(scheduled.torqueTrimNm) || scheduled.torqueTrimNm.some(n => Math.abs(n) > 0.5))))) return inhibit('invalid-gain-schedule')
      // A scaled rate output is the rate PID with every gain and limit scaled; tracking stays in PID units.
      const outputScale = scheduled?.rateScale ?? [1, 1, 1], massKg = scheduled?.massKg ?? model.massKg
      const law = profile.stateFeedback
      const lqrSaturated = [false, false, false]
      const feedback = lqrAngle && law
        ? lqrAngle.map((angle, i) => {
            const command = law.command(i, [lqrTorque[i]!, input.angularRateRadS[i]!, angle, lqrIntegral[i]!])
            if (!Number.isFinite(command)) return Number.NaN
            const limit = liftControlGains.rate[i]!.outputLimit
            if (Math.abs(command) > limit) lqrSaturated[i] = true
            return clampControl(command, limit) * outputScale[i]!
          }) as SensorVector
        : rates.map((n, i) => ratePid[i]!.step(n - input.angularRateRadS[i]!, input.angularRateRadS[i]!, dt) * outputScale[i]!) as SensorVector
      if (observer && observedRate !== null && input.rateCapturedAtMs < observedAtMs) {
        return inhibit('rate-clock-regressed')
      }
      if (observer && observedRate && input.rateCapturedAtMs > observedAtMs) {
        const interval = (input.rateCapturedAtMs - observedAtMs) / 1000, gain = interval / (interval + 1 / (2 * Math.PI * observer.cutoffHz))
        const acting = torqueAt((input.rateCapturedAtMs + observedAtMs) / 2)
        disturbance = disturbance.map((d, i) => d + gain * (observer.inertiaKgM2[i]! * (input.angularRateRadS[i]! - observedRate![i]!) / interval - acting[i]! - d)) as SensorVector
      }
      if (observer && (observedRate === null || input.rateCapturedAtMs > observedAtMs)) {
        observedRate = [...input.angularRateRadS] as SensorVector
        observedAtMs = input.rateCapturedAtMs
      }
      if (feedback.some(n => !Number.isFinite(n))) return inhibit('invalid-state-feedback')
      // The geometric variant cancels the gyroscopic moment of the measured body rate.
      if (attitudeControl === 'geometric-so3-v1') {
        const w = input.angularRateRadS, j = profile.inertiaKgM2!
        const gyroscopic = [w[1]! * j[2]! * w[2]! - w[2]! * j[1]! * w[1]!, w[2]! * j[0]! * w[0]! - w[0]! * j[2]! * w[2]!, w[0]! * j[1]! * w[1]! - w[1]! * j[0]! * w[0]!]
        for (let i = 0; i < 3; i++) feedback[i] = feedback[i]! + gyroscopic[i]!
      }
      const trimmed = scheduled?.torqueTrimNm ? feedback.map((n, i) => n + scheduled.torqueTrimNm![i]!) as SensorVector : feedback
      const torque = observer ? trimmed.map((n, i) => n - clampControl(disturbance[i]!, observer.limitNm)) as SensorVector : trimmed
      const desiredWrench = { thrustN: massKg * simulationLength([acceleration[0], acceleration[1], vertical], math), torqueNm: torque }
      const allocation = allocate(desiredWrench, previous, dt)
      if (lqrAngle && law) {
        // The torque model follows the unscaled, untrimmed feedback torque so scheduled trim and
        // output scaling do not fight the LQR/MPC state feedback loop.
        const torqueBlend = 1 - Math.exp(-dt / law.motorTimeConstantS)
        for (let i = 0; i < 3; i++) {
          const trim = scheduled?.torqueTrimNm?.[i] ?? 0
          const achievedFeedback = (allocation.achieved.torqueNm[i]! - trim) / outputScale[i]!
          lqrTorque[i] = lqrTorque[i]! + torqueBlend * (achievedFeedback - lqrTorque[i]!)
          const k3 = law.integralGain[i]!, bound = k3 > 0 ? liftControlGains.rate[i]!.integralLimit / k3 : 0
          const pushingIntoLimit = lqrSaturated[i] && lqrAngle[i]! * lqrIntegral[i]! >= 0
          if (!allocation.limited && !pushingIntoLimit) lqrIntegral[i] = Math.max(-bound, Math.min(bound, lqrIntegral[i]! + lqrAngle[i]! * dt))
        }
      }
      else for (let i = 0; i < 3; i++) ratePid[i]!.track((allocation.achieved.torqueNm[i]! - torque[i]!) / outputScale[i]!, dt)
      if (observer) {
        const blend = 1 - Math.exp(-dt / observer.motorTimeConstantS)
        motorTorque = motorTorque.map((n, i) => n + (allocation.achieved.torqueNm[i]! - n) * blend) as SensorVector
        torqueHistory.push({ atMs: now, torqueNm: [...motorTorque] as SensorVector })
        while (torqueHistory.length > 1 && now - torqueHistory[0]!.atMs > 200) torqueHistory.shift()
      }
      if (thrustTracking && desiredWrench.thrustN > 1e-9) {
        // Collective anti-windup. The velocity integrators bleed only integral that pushes into the
        // thrust shortfall, and never past zero, so motor spool-up cannot drive them the other way.
        const ratio = allocation.achieved.thrustN / desiredWrench.thrustN
        const achieved = [acceleration[0] * ratio, acceleration[1] * ratio, model.gravityMps2 - vertical * ratio]
        for (let i = 0; i < 3; i++) {
          const residual = achieved[i]! - acceleration[i]!, integral = velocityPid[i]!.state().integral
          const trackingGain = i === 2 ? liftControlGains.verticalVelocity.trackingGain : liftControlGains.velocity.trackingGain
          const step = trackingGain * residual * dt
          if (step * integral >= 0 || Math.abs(residual) < 1e-12) continue
          velocityPid[i]!.track(Math.sign(residual) * Math.min(Math.abs(step), Math.abs(integral)) / (trackingGain * dt), dt)
        }
      }
      previous = allocation.motorsN
      const coasting = now - position.capturedAtMs > liftObservationLimits.fixAgeMs
      return { kind: 'simulated-control' as const, atMs: lastNow, inhibited: false, reason: coasting ? 'position-coast' as const : 'simulation-feedback' as const, physicalFlightEnabled: false as const, boardOutputsInhibited: true as const, motorsN: [...previous] as Motors, limited: allocation.limited, desiredVelocityMps: velocity, desiredAccelerationMps2: acceleration, desiredRatesRadS: rates, desiredWrench, achievedWrench: allocation.achieved, ...(observer ? { disturbanceTorqueNm: [...disturbance] as SensorVector } : {}), integrals: { velocity: velocityPid.map(p => p.state().integral), rate: ratePid.map(p => p.state().integral) } }
    },
  }
}
export type SimulatedControlOutput = ReturnType<ReturnType<typeof createSimulatedLiftController>['step']>
