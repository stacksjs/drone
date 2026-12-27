import type { EstimatorSnapshot } from '../../estimation/estimator'
import type { VehicleMeasurement } from '../types'
import { vehicleReference } from '../measurements'
import { groundModel } from './plant'

export interface GroundObservation {
  healthy: boolean
  reason: string
  positionM: [number, number, number]
  speedMps: number
  wheelSpeedMps: number
  yawRad: number
  yawRateRadS: number
  obstacleM: number
  personM: number
  onSurface: boolean
  stopped: boolean
  guardClosed: boolean
  emergency: boolean
  uncertaintyM: number
}
/**
 * Encoder geometry for one ground chassis. Encoders sit on a driven axle with no lateral slip in
 * the kinematic model; `axleBehindReferenceM` is that axle's distance behind the estimator's
 * reference point, so rigid-body yaw adds that lateral speed at the reference before the slip check.
 */
export interface GroundOdometryChassis {
  calibration: string
  radiusM: number
  trackM: number
  encoderCountsPerRev: number
  axleBehindReferenceM: number
  /** Declared steering angle sensor limit. Omitted means the chassis has no steering sensor. */
  steeringLimitRad?: number
}
export const differentialOdometryChassis: GroundOdometryChassis = Object.freeze({ calibration: 'ground-4096-015-060-v1', radiusM: groundModel.radiusM, trackM: groundModel.trackM, encoderCountsPerRev: groundModel.encoderCountsPerRev, axleBehindReferenceM: 0 })
/** Encoder counts are calibrated to wheel travel, integrated at IMU yaw, then corrected against owned GNSS estimates. */
export function createGroundOdometry(chassis: GroundOdometryChassis = differentialOdometryChassis) {
  if (!chassis || typeof chassis !== 'object'
    || typeof chassis.calibration !== 'string' || chassis.calibration.length === 0
    || !Number.isFinite(chassis.radiusM) || !(chassis.radiusM > 0)
    || !Number.isFinite(chassis.trackM) || !(chassis.trackM > 0)
    || !Number.isFinite(chassis.encoderCountsPerRev) || !(chassis.encoderCountsPerRev > 0)
    || !Number.isFinite(chassis.axleBehindReferenceM)
    || (chassis.steeringLimitRad !== undefined && (!Number.isFinite(chassis.steeringLimitRad) || !(chassis.steeringLimitRad > 0)))) {
    throw new RangeError('Invalid ground odometry chassis')
  }
  const cfg: GroundOdometryChassis = {
    calibration: chassis.calibration,
    radiusM: chassis.radiusM,
    trackM: chassis.trackM,
    encoderCountsPerRev: chassis.encoderCountsPerRev,
    axleBehindReferenceM: chassis.axleBehindReferenceM,
    ...(chassis.steeringLimitRad !== undefined ? { steeringLimitRad: chassis.steeringLimitRad } : {}),
  }
  let previous: VehicleMeasurement | null = null, signature: string | null = null, position: [number, number, number] = [0, 0, 0], wheelSpeed = 0, wheelYawRate = 0, slipSince: number | null = null
  let lastNow = -1
  function invalid(reason: string, resetSlip = true): GroundObservation { if (resetSlip) slipSince = null; return { healthy: false, reason, positionM: [...position], speedMps: 0, wheelSpeedMps: wheelSpeed, yawRad: 0, yawRateRadS: 0, obstacleM: 0, personM: 0, onSurface: false, stopped: false, guardClosed: false, emergency: true, uncertaintyM: 100 } }
  return {
    step(packet: VehicleMeasurement | null, estimate: EstimatorSnapshot, nowMs: number): GroundObservation {
      if (!Number.isFinite(nowMs) || nowMs < lastNow) return invalid('ground-clock-reversal')
      lastNow = nowMs
      const p = estimate.localPosition, a = estimate.attitude
      const reference = vehicleReference(estimate)
      if (!Number.isFinite(estimate.nowMs) || estimate.nowMs !== nowMs || estimate.physicalFlightEnabled !== false || estimate.evidence !== 'fixture' || !estimate.health.localPosition || !estimate.health.tilt || !p || !a || p.frame !== 'LOCAL_NED' || p.origin?.latitudeDeg !== 0 || p.origin?.longitudeDeg !== 0 || p.origin?.ellipsoidHeightM !== 100 || a.reference !== 'GRAVITY_ALIGNED_RELATIVE_YAW' || p.altitudeDatum !== 'WGS84_ELLIPSOID' || !Number.isFinite(p.capturedAtMs) || p.capturedAtMs === null || nowMs - p.capturedAtMs > 200 || p.capturedAtMs > nowMs || !Number.isFinite(p.predictedToMs) || p.predictedToMs < p.capturedAtMs || p.predictedToMs > nowMs || nowMs - p.predictedToMs > 40 || !Number.isFinite(a.capturedAtMs) || a.capturedAtMs === null || nowMs - a.capturedAtMs > 60 || a.capturedAtMs > nowMs || ![...p.positionM, ...p.velocityMps, ...a.eulerRad, ...a.quaternionWxyz].every(Number.isFinite)) return invalid('ground-localization-loss')
      if (!packet || packet.version !== 1 || packet.vehicle !== 'ground' || packet.evidence !== 'modeled-vehicle-sensors' || packet.reference !== reference || !Number.isSafeInteger(packet.sequence) || packet.sequence < 1 || !Number.isSafeInteger(packet.capturedAtMs) || !Number.isSafeInteger(packet.receivedAtMs) || packet.receivedAtMs - packet.capturedAtMs < 20 || packet.receivedAtMs - packet.capturedAtMs > 100 || packet.receivedAtMs > nowMs || packet.capturedAtMs < 0 || nowMs - packet.capturedAtMs + 1 > 140) return invalid('ground-sensor-stale-or-reference')
      const v = packet.values
      const counts = v.encoderCounts
      if (!Array.isArray(counts) || counts.length !== 2 || !counts.every(n => Number.isSafeInteger(n) && Math.abs(n) < 1e9) || v.calibration !== cfg.calibration || (cfg.steeringLimitRad !== undefined && (typeof v.steeringRad !== 'number' || !Number.isFinite(v.steeringRad) || Math.abs(v.steeringRad) > cfg.steeringLimitRad)) || v.clockUncertaintyMs !== 1 || !['obstacleMm', 'personMm'].every(k => Number.isInteger(v[k]) && Number(v[k]) >= 0 && Number(v[k]) <= 20000) || !['onSurface', 'stopped', 'guardClosed', 'emergency', 'bumper'].every(k => typeof v[k] === 'boolean')) return invalid('ground-sensor-invalid')
      if (previous) {
        if (packet.reference !== previous.reference || packet.sequence < previous.sequence || packet.capturedAtMs < previous.capturedAtMs || (packet.sequence > previous.sequence && packet.capturedAtMs <= previous.capturedAtMs)) return invalid('ground-sensor-replay')
        if (packet.sequence === previous.sequence) {
          signature ??= JSON.stringify(previous)
          if (JSON.stringify(packet) !== signature) return invalid('ground-sensor-replay')
        }
      }
      const yaw = a.eulerRad[2], speed = p.velocityMps[0]! * Math.cos(yaw) + p.velocityMps[1]! * Math.sin(yaw)
      if (Math.abs(speed) > 2) return invalid('ground-speed-envelope')
      if (!previous) position = [...p.positionM] as [number, number, number]
      else if (packet.sequence !== previous.sequence) {
        const dt = (packet.capturedAtMs - previous.capturedAtMs) / 1000
        const before = previous.values.encoderCounts as number[]
        const left = (counts[0]! - before[0]!) * 2 * Math.PI * cfg.radiusM / cfg.encoderCountsPerRev
        const right = (counts[1]! - before[1]!) * 2 * Math.PI * cfg.radiusM / cfg.encoderCountsPerRev
        if (dt <= 0 || dt > 0.14 || Math.abs(left) > 0.7 || Math.abs(right) > 0.7) return invalid('ground-encoder-jump')
        const nextWheelSpeed = (left + right) / (2 * dt), nextWheelYawRate = (left - right) / (dt * cfg.trackM)
        if (!Number.isFinite(nextWheelSpeed) || Math.abs(nextWheelSpeed) > 5 || !Number.isFinite(nextWheelYawRate)) return invalid('ground-speed-envelope')
        wheelSpeed = nextWheelSpeed; wheelYawRate = nextWheelYawRate
        position = [
          0.8 * (position[0] + (left + right) / 2 * Math.cos(yaw)) + 0.2 * p.positionM[0]!,
          0.8 * (position[1] + (left + right) / 2 * Math.sin(yaw)) + 0.2 * p.positionM[1]!,
          0,
        ]
      }
      if (!previous || packet.sequence !== previous.sequence) {
        previous = structuredClone(packet); signature = null
      }
      const lateralSpeed = -p.velocityMps[0]! * Math.sin(yaw) + p.velocityMps[1]! * Math.cos(yaw) - cfg.axleBehindReferenceM * wheelYawRate
      if (Math.abs(wheelSpeed - speed) > 0.55 || Math.abs(lateralSpeed) > 0.3) slipSince ??= nowMs
      else slipSince = null
      if (!Array.isArray(p.covarianceBlocks) || p.covarianceBlocks.length < 2 || !p.covarianceBlocks.slice(0, 2).every(c => c && Number.isFinite(c.positionM2) && c.positionM2 >= 0)) return invalid('ground-localization-uncertainty')
      const uncertainty = Math.sqrt(Math.max(...p.covarianceBlocks.slice(0, 2).map(c => c.positionM2))) * 3 + 0.03
      if (!Number.isFinite(uncertainty) || uncertainty > 1) return invalid('ground-localization-uncertainty')
      if (slipSince !== null && nowMs - slipSince >= 200) return invalid('ground-traction-loss', false)
      const blendedSpeed = 0.8 * speed + 0.2 * wheelSpeed
      if (!Number.isFinite(blendedSpeed) || Math.abs(blendedSpeed) > 5) return invalid('ground-speed-envelope')
      return { healthy: true, reason: 'ground-encoder-gnss-fused', positionM: [...position], speedMps: blendedSpeed, wheelSpeedMps: wheelSpeed, yawRad: yaw, yawRateRadS: wheelYawRate, obstacleM: Number(v.obstacleMm) / 1000, personM: Number(v.personMm) / 1000, onSurface: v.onSurface as boolean, stopped: v.stopped as boolean, guardClosed: v.guardClosed as boolean, emergency: !!v.emergency || !!v.bumper, uncertaintyM: uncertainty }
    },
  }
}
/** Distance includes body radius, measurement+lease latency and bounded active braking. Declared neutral engages the independently modeled spring brake. */
export function groundStoppingEnvelope(speedMps: number, ageMs: number, uncertaintyM: number, bodyRadiusM: number = groundModel.bodyRadiusM): number {
  if (![speedMps, ageMs, uncertaintyM, bodyRadiusM].every(Number.isFinite) || Math.abs(speedMps) > 5 || ageMs < 0 || ageMs > 140 || uncertaintyM < 0 || uncertaintyM > 1 || bodyRadiusM < 0 || bodyRadiusM > 5) throw new RangeError('Invalid modeled ground stopping envelope')
  return bodyRadiusM + Math.abs(speedMps) * (ageMs / 1000 + 0.1) + speedMps ** 2 / (2 * 0.5) + uncertaintyM + 0.15
}
