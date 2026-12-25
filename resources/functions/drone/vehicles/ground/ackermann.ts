import type { VehicleMeasurement, VehicleMissionPlan, VehiclePlant, VehiclePlantState } from '../types'
import type { GroundObservation, GroundOdometryChassis } from './odometry'

/**
 * Declared Ackermann chassis: steered front axle, rear axle driven through an open differential,
 * forward-right-down body with the reference point midway between the axles.
 */
export const ackermannModel = Object.freeze({
  massKg: 25,
  yawInertiaKgM2: 3,
  wheelInertiaKgM2: 0.08,
  radiusM: 0.15,
  trackM: 0.6,
  frontAxleM: 0.35,
  rearAxleM: 0.35,
  motorTorqueNm: 3,
  brakeTorqueNm: 4,
  grip: 0.65,
  contactStiffnessNsM: 160,
  axleLateralStiffnessNsM: 320,
  rollingDragNsM: 4,
  yawDragNms: 1.5,
  wheelDragNms: 0.05,
  encoderCountsPerRev: 4096,
  steeringLimitRad: 0.55,
  steeringRateRadS: 1.5,
  steeringQuantumRad: 0.002,
  bodyRadiusM: 0.6,
})
export const ackermannWheelbaseM = ackermannModel.frontAxleM + ackermannModel.rearAxleM
/** Smallest kinematic turning radius at the rear axle, L / tan(steering limit). */
export const ackermannMinimumTurningRadiusM = ackermannWheelbaseM / Math.tan(ackermannModel.steeringLimitRad)
export const ackermannOdometryChassis: GroundOdometryChassis = Object.freeze({ calibration: 'ackermann-4096-015-060-070-v1', radiusM: ackermannModel.radiusM, trackM: ackermannModel.trackM, encoderCountsPerRev: ackermannModel.encoderCountsPerRev, axleBehindReferenceM: ackermannModel.rearAxleM, steeringLimitRad: ackermannModel.steeringLimitRad })

const clip = (n: number, max: number) => Math.max(-max, Math.min(max, n))
const g = 9.80665

/**
 * Planar dynamic bicycle with two driven rear wheels. Axle lateral forces follow the lateral
 * velocity of each axle with a Coulomb bound, so the model stays defined at standstill. The steering
 * servo is rate limited. Actuators: drive torque, steering, mower enable, spring brake.
 */
export function createAckermannPlant(options: { friction?: number } = {}): VehiclePlant {
  const mu = options.friction ?? ackermannModel.grip
  if (!Number.isFinite(mu) || mu < 0.01 || mu > 1) throw new RangeError('Invalid modeled wheel friction')
  let n = 0, e = 0, yaw = 0, u = 0, v = 0, r = 0, left = 0, right = 0, leftAngle = 0, rightAngle = 0, steering = 0, mower = 0
  let state: VehiclePlantState
  function update(an = 0, ae = 0) {
    state = { positionM: [n, e, 0], velocityMps: [u * Math.cos(yaw) - v * Math.sin(yaw), u * Math.sin(yaw) + v * Math.cos(yaw), 0], accelerationMps2: [an, ae, 0], angularRateRadS: [0, 0, r], quaternionWxyz: [Math.cos(yaw / 2), 0, 0, Math.sin(yaw / 2)], onSurface: true, details: { leftWheelRadS: left, rightWheelRadS: right, leftAngleRad: leftAngle, rightAngleRad: rightAngle, steeringRad: steering, speedMps: u, lateralMps: v, yawRad: yaw, mowerEnabled: mower > 0, friction: mu } }
  }
  update()
  return {
    snapshot: () => structuredClone(state),
    step(command, dt, environment) {
      if (!Array.isArray(command) || command.length !== 4 || !command.every(Number.isFinite) || Math.abs(command[0]!) > 1 || Math.abs(command[1]!) > 1 || command[2]! < 0 || command[2]! > 1 || command[3]! < 0 || command[3]! > 1 || !Number.isFinite(dt) || dt <= 0 || dt > 0.01 || !environment.windMps.every(Number.isFinite) || !environment.currentMps.every(Number.isFinite)) throw new RangeError('Invalid Ackermann actuator command')
      const m = ackermannModel, a = m.frontAxleM, b = m.rearAxleM
      steering += clip(command[1]! * m.steeringLimitRad - steering, m.steeringRateRadS * dt)
      const front = -Math.sin(steering) * u + Math.cos(steering) * (v + a * r)
      const frontLateral = clip(-m.axleLateralStiffnessNsM * front, mu * m.massKg * g / 2)
      const rearLateral = clip(-m.axleLateralStiffnessNsM * (v - b * r), mu * m.massKg * g / 2)
      const longitudinalLimit = Math.sqrt(Math.max(0, (mu * m.massKg * g / 4) ** 2 - (rearLateral / 2) ** 2))
      // The left wheel sits at -track/2, so a clockwise (positive NED) yaw rate speeds its contact patch.
      const fl = clip(m.contactStiffnessNsM * (left * m.radiusM - (u + r * m.trackM / 2)), longitudinalLimit)
      const fr = clip(m.contactStiffnessNsM * (right * m.radiusM - (u - r * m.trackM / 2)), longitudinalLimit)
      const forceX = fl + fr - frontLateral * Math.sin(steering) - m.rollingDragNsM * u
      const forceY = rearLateral + frontLateral * Math.cos(steering)
      const moment = a * frontLateral * Math.cos(steering) - b * rearLateral + (fl - fr) * m.trackM / 2 - m.yawDragNms * r
      left += (command[0]! * m.motorTorqueNm - fl * m.radiusM - m.wheelDragNms * left) / m.wheelInertiaKgM2 * dt
      right += (command[0]! * m.motorTorqueNm - fr * m.radiusM - m.wheelDragNms * right) / m.wheelInertiaKgM2 * dt
      // Normally engaged mechanical brake removes wheel momentum, never drives reverse.
      const brakeDelta = command[3]! * m.brakeTorqueNm / m.wheelInertiaKgM2 * dt
      left = Math.sign(left) * Math.max(0, Math.abs(left) - brakeDelta)
      right = Math.sign(right) * Math.max(0, Math.abs(right) - brakeDelta)
      leftAngle += left * dt; rightAngle += right * dt
      const du = forceX / m.massKg + v * r, dv = forceY / m.massKg - u * r
      u += du * dt; v += dv * dt; r += moment / m.yawInertiaKgM2 * dt; yaw += r * dt
      const an = (forceX * Math.cos(yaw) - forceY * Math.sin(yaw)) / m.massKg
      const ae = (forceX * Math.sin(yaw) + forceY * Math.cos(yaw)) / m.massKg
      n += (u * Math.cos(yaw) - v * Math.sin(yaw)) * dt; e += (u * Math.sin(yaw) + v * Math.cos(yaw)) * dt; mower = command[2]!
      update(an, ae)
      if (![n, e, yaw, u, v, r, left, right, steering].every(Number.isFinite)) throw new RangeError('Ackermann model diverged')
      return structuredClone(state)
    },
  }
}

/** Rear encoder counts and a quantized steering angle sensor. */
export function renderAckermannSensors(state: VehiclePlantState): Pick<VehicleMeasurement['values'], 'calibration' | 'encoderCounts' | 'steeringRad'> {
  const counts = [Number(state.details.leftAngleRad), Number(state.details.rightAngleRad)].map(angle => Math.round(angle * ackermannModel.encoderCountsPerRev / (2 * Math.PI)))
  return { calibration: ackermannOdometryChassis.calibration, encoderCounts: counts, steeringRad: Math.round(Number(state.details.steeringRad) / ackermannModel.steeringQuantumRad) * ackermannModel.steeringQuantumRad }
}

type Point = [number, number, number]

/**
 * Strip coverage for a chassis that cannot turn in place. Adjacent strips closer than two turning
 * radii are joined by a headland omega turn: away from the next strip, around a loop beyond the
 * strip end, then back in line with the next strip. Every arc keeps the declared turning radius.
 */
export function planAckermannCoverage(options: { lengthM: number, lanes: number, swathM: number, turningRadiusM: number, spacingM?: number }) {
  const { lengthM, lanes, swathM, turningRadiusM: radius } = options, spacing = options.spacingM ?? 0.6
  if (!Number.isFinite(lengthM) || lengthM < 1 || lengthM > 4 || !Number.isSafeInteger(lanes) || lanes < 1 || lanes > 3 || !Number.isFinite(swathM) || swathM < 0.5 || swathM > 1 || !Number.isFinite(radius) || radius < ackermannMinimumTurningRadiusM || radius > 3 || swathM > 2 * radius || !Number.isFinite(spacing) || spacing < 0.2 || spacing > 1)
    throw new RangeError('Ackermann coverage supports 1..4m length, 1..3 lanes, 0.5..1m swath, a turning radius from the chassis minimum to 3m no less than half the swath, and 0.2..1m turn spacing')
  const segments: { kind: 'strip' | 'turn', pointsM: Point[] }[] = []
  for (let lane = 0; lane < lanes; lane++) {
    const north = lane % 2 === 0, y = lane * swathM
    segments.push({ kind: 'strip', pointsM: [[north ? lengthM : 0, y, 0]] })
    if (lane < lanes - 1) segments.push({ kind: 'turn', pointsM: omegaTurn(north ? lengthM : 0, y, north ? 1 : -1, swathM, radius, spacing) })
  }
  const d = swathM, loopCenter = Math.sqrt(4 * radius ** 2 - (d / 2 + radius) ** 2)
  return {
    segments,
    pointsM: segments.flatMap(s => s.pointsM),
    swathM,
    turningRadiusM: radius,
    modeledStripAreaM2: lengthM * lanes * swathM,
    headlandM: lanes > 1 ? loopCenter + radius : 0,
    footprintM: { minNorth: lanes > 1 ? -(loopCenter + radius) : 0, maxNorth: lengthM + (lanes > 1 ? loopCenter + radius : 0), minEast: -swathM / 2 - (lanes > 1 ? radius - d / 2 : 0), maxEast: (lanes - 0.5) * swathM + (lanes > 1 ? radius - d / 2 : 0) },
    limitations: ['rectangular-flat-ground-only', 'no-obstacle-replanning', 'headland-must-be-clear', 'actual-coverage-requires-measured-cut-width'],
  }
}

/**
 * Omega turn from a strip end at (north, east) heading `heading` (+1 north, -1 south) to the next
 * strip `d` metres east, heading the other way. Canonical frame: X along the heading, Y toward the
 * next strip. Circle centers C1 (0, -R), C2 (X2, d/2) and C3 (0, d + R) are mutually tangent.
 */
function omegaTurn(north: number, east: number, heading: 1 | -1, d: number, radius: number, spacing: number): Point[] {
  const x2 = Math.sqrt(4 * radius ** 2 - (d / 2 + radius) ** 2)
  const c1 = [0, -radius], c2 = [x2, d / 2], c3 = [0, d + radius]
  const arcs: { c: number[], from: number, to: number }[] = [
    { c: c1, from: Math.PI / 2, to: Math.atan2(c2[1]! - c1[1]!, c2[0]! - c1[0]!) },
    { c: c2, from: Math.atan2(c1[1]! - c2[1]!, c1[0]! - c2[0]!), to: Math.atan2(c3[1]! - c2[1]!, c3[0]! - c2[0]!) },
    { c: c3, from: Math.atan2(c2[1]! - c3[1]!, c2[0]! - c3[0]!), to: -Math.PI / 2 },
  ]
  const canonical: [number, number][] = []
  for (const arc of arcs) {
    const sweep = arc.to - arc.from, steps = Math.max(1, Math.ceil(Math.abs(sweep) * radius / spacing))
    for (let i = 1; i <= steps; i++) {
      const angle = arc.from + sweep * i / steps
      canonical.push([arc.c[0]! + radius * Math.cos(angle), arc.c[1]! + radius * Math.sin(angle)])
    }
  }
  // The last arc point is the next strip start; snap it so floating error never moves the strip.
  canonical[canonical.length - 1] = [0, d]
  return canonical.map(([x, y]) => [north + heading * x, east + y, 0])
}

/** Declared pursuit and maneuver constants for the owned Ackermann controller. */
export const ackermannControl = Object.freeze({
  cruiseMps: 0.6,
  reverseMps: 0.3,
  approachGain: 0.7,
  stopRadiusM: 0.12,
  /** Pure pursuit looks this far along the remaining drive-through chain. */
  lookaheadM: 0.9,
  speedGain: 1.3,
  feedForward: 0.12,
  driveLimit: 0.65,
  /** Reverse when the pursued point lies this far inside a minimum turning circle; resume forward beyond the exit scale. */
  reverseEnterScale: 0.9,
  reverseExitScale: 1.25,
  /** Slow while the steering servo is more than this from its command. */
  steeringSettleRad: 0.2,
})

export interface AckermannCommand { drive: number, steering: number, brake: number, reversing: boolean }
export interface AckermannPath { pathM: Point[], stopAtEnd: boolean }

/**
 * The current target followed by every later waypoint the plan lets the vehicle drive through,
 * ending at the first one it must stop at. Other task kinds pursue their own target and stop there.
 */
export function ackermannPath(plan: VehicleMissionPlan, taskId: string, targetM: Point): AckermannPath {
  const through = (t: VehicleMissionPlan['tasks'][number] | undefined) => !!t && t.kind === 'waypoint' && t.maxArrivalSpeedMps >= ackermannControl.cruiseMps / 2
  let task = plan.tasks.find(t => t.id === taskId)
  const pathM: Point[] = [[...targetM]]
  if (!through(task)) return { pathM, stopAtEnd: true }
  while (through(task) && pathM.length < plan.tasks.length) {
    const next = plan.tasks.find(t => t.id === ('next' in task! ? task!.next : undefined))
    if (!next || next.kind !== 'waypoint') return { pathM, stopAtEnd: true }
    pathM.push([...next.positionM])
    task = next
  }
  return { pathM, stopAtEnd: !through(task) }
}

/**
 * Pure pursuit of a point one lookahead along the remaining drive-through chain, with a reverse
 * maneuver when that point lies inside a minimum turning circle and so cannot be reached forward.
 * Backing up with opposite lock swings the nose toward it until it is reachable. A point behind the
 * vehicle but outside both circles gets full lock toward its side.
 */
export function createAckermannSteering() {
  const k = ackermannControl, m = ackermannModel, radius = ackermannMinimumTurningRadiusM
  let reversing = false
  return {
    reset() { reversing = false },
    step(o: GroundObservation, steeringRad: number, path: AckermannPath): AckermannCommand {
      const here: [number, number] = [o.positionM[0], o.positionM[1]]
      let remaining = 0, carrot: [number, number] | null = null, from = here
      for (const point of path.pathM) {
        const leg = Math.hypot(point[0] - from[0], point[1] - from[1])
        if (!carrot && leg > 1e-12 && remaining + leg >= k.lookaheadM) {
          const t = (k.lookaheadM - remaining) / leg
          carrot = [from[0] + (point[0] - from[0]) * t, from[1] + (point[1] - from[1]) * t]
        }
        remaining += leg; from = [point[0], point[1]]
      }
      carrot ??= from
      const dn = carrot[0] - here[0], de = carrot[1] - here[1], distance = Math.hypot(dn, de)
      const x = dn * Math.cos(o.yawRad) + de * Math.sin(o.yawRad), y = -dn * Math.sin(o.yawRad) + de * Math.cos(o.yawRad)
      const side = y >= 0 ? 1 : -1, centerDistance = Math.hypot(x, y - side * radius)
      if (path.stopAtEnd && remaining < k.stopRadiusM) { reversing = false; return { drive: 0, steering: 0, brake: 1, reversing } }
      if (!reversing && centerDistance < radius * k.reverseEnterScale) reversing = true
      else if (reversing && centerDistance > radius * k.reverseExitScale) reversing = false
      let steer: number, target: number
      if (reversing) {
        steer = -side
        target = -k.reverseMps
      }
      else {
        steer = x <= 0 ? side : clip(Math.atan(ackermannWheelbaseM * 2 * y / Math.max(distance, 0.05) ** 2) / m.steeringLimitRad, 1)
        target = path.stopAtEnd ? Math.min(k.cruiseMps, remaining * k.approachGain) : k.cruiseMps
      }
      if (Math.abs(steer * m.steeringLimitRad - steeringRad) > k.steeringSettleRad) target *= 0.3
      const drive = clip(k.speedGain * (target - o.speedMps) + k.feedForward * target, k.driveLimit)
      return { drive, steering: steer, brake: 0, reversing }
    },
  }
}

/** Mowing mission over Ackermann strips joined by drive-through headland turn points. */
export function ackermannMowingMission(base: VehicleMissionPlan): VehicleMissionPlan {
  const coverage = planAckermannCoverage({ lengthM: 3, lanes: 2, swathM: 0.8, turningRadiusM: 1.4 })
  // Strip ends allow 15 s for 3 m; a turn point is under 0.6 m from the previous one.
  const stop = { acceptanceM: 0.22, maxArrivalSpeedMps: 0.08, settleMs: 300, timeoutMs: 15000 }
  const strip = { acceptanceM: 0.35, maxArrivalSpeedMps: 0.7, settleMs: 0, timeoutMs: 15000 }
  const turn = { acceptanceM: 0.35, maxArrivalSpeedMps: 0.7, settleMs: 0, timeoutMs: 5000 }
  const points = coverage.segments.flatMap(segment => segment.pointsM.map(positionM => ({ positionM, kind: segment.kind })))
  const tasks = points.map((point, i) => ({ id: `coverage-${i}`, kind: 'waypoint' as const, positionM: point.positionM, ...(i === points.length - 1 ? stop : point.kind === 'turn' ? turn : strip), next: i === points.length - 1 ? 'disable' : `coverage-${i + 1}` }))
  const index = base.tasks.findIndex(t => t.id === 'coverage-0'), after = base.tasks.findIndex(t => t.id === 'disable')
  if (index < 0 || after < index) throw new RangeError('Ackermann mowing needs the ground mowing plan')
  return { ...structuredClone(base), id: 'ground-ackermann-mowing-coverage', fence: { ...base.fence, radiusM: 12 }, tasks: [...structuredClone(base.tasks.slice(0, index)), ...tasks, ...structuredClone(base.tasks.slice(after)).map(t => t.kind === 'return' ? { ...t, timeoutMs: 30000 } : t)] }
}
