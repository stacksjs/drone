import type { SensorVector } from '../sensors/types'
import type { JerkLimitedMove } from '../controls/trajectory'
import { wrapAngleRad } from '../internal/math'
import { planJerkLimitedMove } from '../controls/trajectory'

/**
 * Planned camera paths with a point-of-interest gimbal, as pure geometry for simulation evidence.
 *
 * A dolly is a straight LOCAL_NED segment. An orbit is a horizontal arc about a centre at fixed
 * down. Either is traversed by a rest-to-rest jerk-limited move along its arc length, and the gimbal
 * points the camera at the POI from the planned position: yaw from north, pitch positive up.
 * Curvature adds lateral acceleration and jerk, and the POI geometry sets gimbal rates, so the plan
 * samples every millisecond and lowers the along-path limits until each declared limit holds. An
 * optional pitch range refuses paths the gimbal cannot point along. `flyCameraPath` flies plans
 * through the owned loop; the plan itself is not connected to the cinema runtime.
 */
export const cameraPathModel = Object.freeze({
  version: 'camera-path-v1',
  sampleIntervalS: 0.001,
  maximumAttempts: 40,
  reduction: 0.9,
  maximumDurationS: 600,
})

export type CameraPathShape =
  | { kind: 'dolly', fromM: SensorVector, toM: SensorVector }
  | { kind: 'orbit', centerM: SensorVector, radiusM: number, startRad: number, sweepRad: number }

export interface CameraPathLimits {
  speedMps: number
  accelerationMps2: number
  jerkMps3: number
  gimbalRateRadS: number
  gimbalAccelerationRadS2: number
  /** Closest allowed range from camera to POI. */
  minimumRangeM: number
  /**
   * Optional camera pitch travel, positive up, as [lowest, highest]. With a level vehicle this is the
   * gimbal's mechanical pitch range; a path that needs pitch outside it is refused before flight.
   */
  pitchRangeRad?: [number, number]
}

export interface CameraPathSample {
  tS: number
  positionM: SensorVector
  velocityMps: SensorVector
  accelerationMps2: SensorVector
  jerkMps3: SensorVector
  gimbal: { yawRad: number, pitchRad: number, yawRateRadS: number, pitchRateRadS: number }
}

export interface CameraPathPeaks {
  speedMps: number
  accelerationMps2: number
  jerkMps3: number
  gimbalRateRadS: number
  gimbalAccelerationRadS2: number
  minimumRangeM: number
}

export type CameraPathPlan =
  | { feasible: true, version: 'camera-path-v1', lengthM: number, durationS: number, attempts: number, alongPath: JerkLimitedMove, peaks: CameraPathPeaks, sample(tS: number): CameraPathSample }
  | { feasible: false, version: 'camera-path-v1', reason: 'poi-too-close' | 'limits-not-met' | 'gimbal-travel', attempts: number, peaks: CameraPathPeaks | null }

const vector = (v: unknown, limit = 1e4): v is SensorVector => Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= limit)
const positive = (n: unknown, limit = 1e4): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= limit

/** Position, unit tangent, curvature vector and length for an arc-length parameter. */
function geometry(shape: CameraPathShape) {
  if (shape.kind === 'dolly') {
    const d = shape.toM.map((n, i) => n - shape.fromM[i]!) as SensorVector, length = Math.hypot(...d)
    const tangent = d.map(n => n / length) as SensorVector
    return { length, at: (s: number) => ({ p: shape.fromM.map((n, i) => n + tangent[i]! * s) as SensorVector, t: tangent, k: [0, 0, 0] as SensorVector }) }
  }
  const { centerM: c, radiusM: r, startRad, sweepRad } = shape, direction = Math.sign(sweepRad)
  return {
    length: Math.abs(sweepRad) * r,
    at: (s: number) => {
      const angle = startRad + direction * s / r, cos = Math.cos(angle), sin = Math.sin(angle)
      return { p: [c[0] + r * cos, c[1] + r * sin, c[2]] as SensorVector, t: [-direction * sin, direction * cos, 0] as SensorVector, k: [-cos / r, -sin / r, 0] as SensorVector }
    },
  }
}

function pointing(position: SensorVector, poi: SensorVector) {
  const d = poi.map((n, i) => n - position[i]!) as SensorVector
  return { yaw: Math.atan2(d[1], d[0]), pitch: Math.atan2(-d[2], Math.hypot(d[0], d[1])), range: Math.hypot(...d) }
}

export function planCameraPath(shape: CameraPathShape, poiM: SensorVector, limits: CameraPathLimits): CameraPathPlan {
  const valid = shape && (shape.kind === 'dolly'
    ? vector(shape.fromM) && vector(shape.toM) && Math.hypot(...shape.toM.map((n, i) => n - shape.fromM[i]!)) > 1e-3
    : shape.kind === 'orbit' && vector(shape.centerM) && positive(shape.radiusM, 1e3) && Number.isFinite(shape.startRad) && Number.isFinite(shape.sweepRad) && Math.abs(shape.sweepRad) > 1e-3 && Math.abs(shape.sweepRad) <= 4 * Math.PI)
  if (!valid || !vector(poiM) || !limits || !positive(limits.speedMps, 100) || !positive(limits.accelerationMps2, 100) || !positive(limits.jerkMps3, 1e3)
    || !positive(limits.gimbalRateRadS, 20) || !positive(limits.gimbalAccelerationRadS2, 200) || !positive(limits.minimumRangeM, 1e3)
    || (limits.pitchRangeRad !== undefined && !(Array.isArray(limits.pitchRangeRad) && limits.pitchRangeRad.length === 2 && limits.pitchRangeRad.every(n => Number.isFinite(n) && Math.abs(n) <= Math.PI / 2) && limits.pitchRangeRad[0] < limits.pitchRangeRad[1]))) {
    throw new RangeError('Invalid camera path')
  }
  const path = geometry(shape), h = cameraPathModel.sampleIntervalS
  if (limits.pitchRangeRad) {
    // Pitch depends only on geometry, so check it along the path with a bounded step budget before timing.
    const [lowest, highest] = limits.pitchRangeRad, steps = Math.min(20000, Math.max(1, Math.ceil(path.length / 0.01)))
    for (let k = 0; k <= steps; k++) {
      const { pitch } = pointing(path.at(path.length * k / steps).p, poiM)
      if (pitch < lowest || pitch > highest) return { feasible: false, version: 'camera-path-v1', reason: 'gimbal-travel', attempts: 0, peaks: null }
    }
  }
  const at = (move: JerkLimitedMove, tS: number) => {
    const m = move.sample(tS), g = path.at(m.position)
    // Chain rule on an arc-length curve: a = s'' T + s'^2 k, j = s''' T + 3 s' s'' k + s'^3 k'.
    // For a circle k' = -|k|^2 T s', and a line has k = 0.
    const curvature2 = g.k.reduce((sum, n) => sum + n * n, 0)
    const velocity = g.t.map(n => n * m.velocity) as SensorVector
    const acceleration = g.t.map((n, i) => n * m.acceleration + g.k[i]! * m.velocity ** 2) as SensorVector
    const jerk = g.t.map((n, i) => n * (m.jerk - curvature2 * m.velocity ** 3) + 3 * g.k[i]! * m.velocity * m.acceleration) as SensorVector
    return { p: g.p, velocity, acceleration, jerk }
  }
  const analyticGimbalRates = (p: SensorVector, v: SensorVector) => {
    const dx = poiM[0] - p[0], dy = poiM[1] - p[1], dz = poiM[2] - p[2]
    const horizontal2 = dx * dx + dy * dy, range2 = horizontal2 + dz * dz
    const ddx = -v[0], ddy = -v[1], ddz = -v[2]
    const horizontal = Math.sqrt(horizontal2)
    const yawRate = horizontal2 < 1e-12 ? 0 : (dx * ddy - dy * ddx) / horizontal2
    const pitchRate = range2 < 1e-12
      ? 0
      : horizontal < 1e-6
        ? (Math.abs(dz) < 1e-6 ? 0 : Math.sign(dz) * Math.hypot(ddx, ddy) / Math.sqrt(range2))
        : (-ddz * horizontal + dz * (dx * ddx + dy * ddy) / horizontal) / range2
    return { yawRate, pitchRate }
  }
  const evaluate = (move: JerkLimitedMove): CameraPathPeaks => {
    const peaks: CameraPathPeaks = { speedMps: 0, accelerationMps2: 0, jerkMps3: 0, gimbalRateRadS: 0, gimbalAccelerationRadS2: 0, minimumRangeM: Infinity }
    // Uniform step count capped for bounded work, avoiding trailing fractional-dt acceleration spikes.
    const steps = Math.min(20_000, Math.max(2, Math.ceil(move.durationS / h)))
    const dt = move.durationS / steps
    let prevYawRate: number | null = null, prevPitchRate: number | null = null
    let prevYaw: number | null = null, prevPitch: number | null = null
    let prevFdYawRate: number | null = null, prevFdPitchRate: number | null = null
    for (let k = 0; k <= steps; k++) {
      const t = k === steps ? move.durationS : k * dt
      const s = at(move, t)
      const look = pointing(s.p, poiM)
      peaks.speedMps = Math.max(peaks.speedMps, Math.hypot(s.velocity[0], s.velocity[1], s.velocity[2]))
      peaks.accelerationMps2 = Math.max(peaks.accelerationMps2, Math.hypot(s.acceleration[0], s.acceleration[1], s.acceleration[2]))
      peaks.jerkMps3 = Math.max(peaks.jerkMps3, Math.hypot(s.jerk[0], s.jerk[1], s.jerk[2]))
      peaks.minimumRangeM = Math.min(peaks.minimumRangeM, look.range)
      const { yawRate, pitchRate } = analyticGimbalRates(s.p, s.velocity)
      peaks.gimbalRateRadS = Math.max(peaks.gimbalRateRadS, Math.abs(yawRate), Math.abs(pitchRate))
      if (prevYaw !== null && dt > 0) {
        const yawDelta = wrapAngleRad(look.yaw - prevYaw)
        const pitchDelta = look.pitch - prevPitch!
        if (Math.abs(yawDelta) > Math.PI / 2) {
          // Passing through or across the nadir/zenith gimbal-lock singularity causes an uncommandable ~180 deg yaw flip.
          peaks.gimbalRateRadS = Number.POSITIVE_INFINITY
          peaks.gimbalAccelerationRadS2 = Number.POSITIVE_INFINITY
        }
        else {
          const fdYawRate = yawDelta / dt
          const fdPitchRate = pitchDelta / dt
          peaks.gimbalRateRadS = Math.max(peaks.gimbalRateRadS, Math.abs(fdYawRate), Math.abs(fdPitchRate))
          if (prevFdYawRate !== null) {
            peaks.gimbalAccelerationRadS2 = Math.max(
              peaks.gimbalAccelerationRadS2,
              Math.abs(fdYawRate - prevFdYawRate) / dt,
              Math.abs(fdPitchRate - prevFdPitchRate!) / dt,
            )
          }
          prevFdYawRate = fdYawRate
          prevFdPitchRate = fdPitchRate
        }
      }
      if (prevYawRate !== null && dt > 0) {
        peaks.gimbalAccelerationRadS2 = Math.max(
          peaks.gimbalAccelerationRadS2,
          Math.abs(yawRate - prevYawRate) / dt,
          Math.abs(pitchRate - prevPitchRate!) / dt,
        )
      }
      prevYawRate = yawRate
      prevPitchRate = pitchRate
      prevYaw = look.yaw
      prevPitch = look.pitch
    }
    return peaks
  }
  const within = (p: CameraPathPeaks) => p.speedMps <= limits.speedMps * (1 + 1e-9) && p.accelerationMps2 <= limits.accelerationMps2 * (1 + 1e-9) && p.jerkMps3 <= limits.jerkMps3 * (1 + 1e-9)
    && p.gimbalRateRadS <= limits.gimbalRateRadS && p.gimbalAccelerationRadS2 <= limits.gimbalAccelerationRadS2
  let alongPath = { speed: limits.speedMps, acceleration: limits.accelerationMps2, jerk: limits.jerkMps3 }
  let peaks: CameraPathPeaks | null = null
  for (let attempt = 1; attempt <= cameraPathModel.maximumAttempts; attempt++) {
    const move = planJerkLimitedMove(path.length, alongPath)
    if (move.durationS > cameraPathModel.maximumDurationS) return { feasible: false, version: 'camera-path-v1', reason: 'limits-not-met', attempts: attempt, peaks }
    peaks = evaluate(move)
    if (peaks.minimumRangeM < limits.minimumRangeM) return { feasible: false, version: 'camera-path-v1', reason: 'poi-too-close', attempts: attempt, peaks }
    if (within(peaks)) {
      return {
        feasible: true,
        version: 'camera-path-v1',
        lengthM: path.length,
        durationS: move.durationS,
        attempts: attempt,
        alongPath: move,
        peaks,
        sample(tS: number): CameraPathSample {
          const s = at(move, tS), look = pointing(s.p, poiM)
          const { yawRate, pitchRate } = analyticGimbalRates(s.p, s.velocity)
          return { tS, positionM: s.p, velocityMps: s.velocity, accelerationMps2: s.acceleration, jerkMps3: s.jerk, gimbal: { yawRad: look.yaw, pitchRad: look.pitch, yawRateRadS: yawRate, pitchRateRadS: pitchRate } }
        },
      }
    }
    alongPath = { speed: alongPath.speed * cameraPathModel.reduction, acceleration: alongPath.acceleration * cameraPathModel.reduction, jerk: alongPath.jerk * cameraPathModel.reduction }
  }
  return { feasible: false, version: 'camera-path-v1', reason: 'limits-not-met', attempts: cameraPathModel.maximumAttempts, peaks }
}
