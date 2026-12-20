import type { Quaternion } from '../estimation/frames'
import type { SensorVector } from '../sensors/types'
import type { CameraPathLimits, CameraPathShape } from './path'
import { multiplyQuaternion, rotateBodyToNed } from '../estimation/frames'
import { createNavigationFlight } from '../navigation/flight-loop'
import { cinemaGoal, cinemaJointQuaternion, neutralOptical, withinCinemaTravel } from './gimbal'
import { planCameraPath } from './path'

/**
 * Flies a planned camera path through the owned rigid body, estimator and position controller while
 * a modeled three-axis gimbal points at the POI.
 *
 * Every 20 ms the controller receives the plan's position and a yaw facing the POI, and the gimbal
 * receives joint angles computed by `cinemaGoal` from the **estimated** position and attitude, so
 * vehicle and gimbal frames meet only through the estimate. The gimbal is a kinematic servo: each
 * joint follows its latest goal under declared rate and acceleration limits and the cinema joint
 * travel. Pointing error and realized motion are evaluated from truth after the run.
 *
 * The controller takes positions only, with no velocity feedforward, so it lags a moving plan.
 */
export const cameraPathFlightModel = Object.freeze({
  takeoffHoldMs: 12000,
  settleAfterMs: 4000,
  gimbalRateRadS: 1.5,
  gimbalAccelerationRadS2: 6,
  /** Duration of the quintic ramp that slows the plan clock to a pause or speeds it back up. */
  interruptionRampS: 4,
})

const jointTravelRad = [20, 45, 45].map(n => n * Math.PI / 180)

/** Quintic smoothstep: zero first and second derivatives at both ends. */
const smoother = (u: number) => { const x = Math.max(0, Math.min(1, u)); return x * x * x * (10 - 15 * x + 6 * x * x) }

/**
 * Rate of the plan clock during an operator interruption: 1 until `pauseAtS` of shot time, a ramp
 * down to 0, a hold, and a ramp back to 1. Scaling time keeps the path geometry and POI pointing,
 * and with the quintic ramp the extra acceleration and jerk stay bounded by speed over ramp time.
 */
export function cameraPathClockRate(shotS: number, interruption: { pauseAtS: number, holdS: number } | null) {
  if (!interruption) return 1
  const { pauseAtS: a, holdS: h } = interruption, r = cameraPathFlightModel.interruptionRampS
  if (shotS < a) return 1
  if (shotS < a + r) return 1 - smoother((shotS - a) / r)
  if (shotS < a + r + h) return 0
  return smoother((shotS - a - r - h) / r)
}

export const cameraPathFlightCases = ['dolly', 'orbit', 'steep-dolly'] as const
export type CameraPathFlightCase = typeof cameraPathFlightCases[number]

/** Declared shot limits shared by the retained cases. */
export const cameraPathFlightLimits: CameraPathLimits = Object.freeze({ speedMps: 1, accelerationMps2: 0.5, jerkMps3: 1, gimbalRateRadS: 0.5, gimbalAccelerationRadS2: 0.5, minimumRangeM: 2 })

export const cameraPathFlightShapes: Readonly<Record<CameraPathFlightCase, { shape: CameraPathShape, poiM: SensorVector }>> = Object.freeze({
  // An 8 m dolly past a ground POI 5 m to the side.
  dolly: { shape: { kind: 'dolly', fromM: [-4, 0, -3], toM: [4, 0, -3] }, poiM: [0, 5, 0] },
  // A quarter orbit at 5 m radius around a ground POI.
  orbit: { shape: { kind: 'orbit', centerM: [0, 0, -3], radiusM: 5, startRad: Math.PI, sweepRad: Math.PI / 2 }, poiM: [0, 0, 0] },
  // The same dolly 2 m from the POI needs 56 degrees of down pitch, beyond the 45 degree joint travel.
  'steep-dolly': { shape: { kind: 'dolly', fromM: [-4, 0, -3], toM: [4, 0, -3] }, poiM: [0, 2, 0] },
})

export function flyCameraPath(options: { case?: CameraPathFlightCase, shape?: CameraPathShape, poiM?: SensorVector, limits?: CameraPathLimits, interruption?: { pauseAtS: number, holdS: number } } = {}) {
  const chosen = options.case ?? 'dolly'
  if (!cameraPathFlightCases.includes(chosen)) throw new RangeError('Invalid camera path flight case')
  const shape = options.shape ?? cameraPathFlightShapes[chosen].shape, poiM = options.poiM ?? cameraPathFlightShapes[chosen].poiM, limits = options.limits ?? cameraPathFlightLimits
  const plan = planCameraPath(shape, poiM, limits)
  if (!plan.feasible) return { evidence: 'owned-camera-path-flight-simulation' as const, physicalFlightEnabled: false as const, feasible: false as const, reason: plan.reason }
  const interruption = options.interruption ?? null
  if (interruption && !(Number.isFinite(interruption.pauseAtS) && interruption.pauseAtS > 0 && interruption.pauseAtS < plan.durationS && Number.isFinite(interruption.holdS) && interruption.holdS >= 0 && interruption.holdS <= 60)) throw new RangeError('Invalid camera path interruption')
  const k = cameraPathFlightModel, flight = createNavigationFlight()
  const startMs = k.takeoffHoldMs, limitMs = startMs + Math.ceil((plan.durationS + (interruption ? interruption.holdS + 2 * k.interruptionRampS : 0)) * 1000 / 20) * 20 + 20000
  // Plan time advances at the clock rate; without an interruption it is shot time exactly.
  let tau = 0, endMs: number | null = null, stopMs = limitMs + k.settleAfterMs
  const holdRows: { driftM: number, pointingErrorRad: number }[] = []
  const joints: SensorVector = [0, 0, 0], jointRates: SensorVector = [0, 0, 0]
  let goal: SensorVector | null = null
  let goalUnavailableMs = 0, travelLimitedMs = 0
  const rows: { atMs: number, positionErrorM: number, pointingErrorRad: number, accelerationMps2: SensorVector, jointsRad: SensorVector }[] = []
  for (let nowMs = 0; nowMs <= limitMs + k.settleAfterMs; nowMs += 4) {
    flight.advance(nowMs, { obstacles: [], groundNorthSlope: 0, landingM: [40, 40, 0] })
    // Gimbal servo at the physics step, toward the latest goal under rate, acceleration and travel limits.
    if (goal) {
      for (let i = 0; i < 3; i++) {
        const stopping = jointRates[i]! ** 2 / (2 * k.gimbalAccelerationRadS2), error = goal[i]! - joints[i]!
        const desired = Math.abs(error) <= stopping ? 0 : Math.sign(error) * k.gimbalRateRadS
        const change = Math.max(-k.gimbalAccelerationRadS2 * 0.004, Math.min(k.gimbalAccelerationRadS2 * 0.004, desired - jointRates[i]!))
        jointRates[i] = jointRates[i]! + change
        // Settle exactly once within one step of the goal, only from a rate one step of acceleration can stop.
        if (Math.abs(error) <= Math.abs(jointRates[i]!) * 0.004 && Math.abs(jointRates[i]!) <= k.gimbalAccelerationRadS2 * 0.004) { joints[i] = goal[i]!; jointRates[i] = 0 }
        else joints[i] = joints[i]! + jointRates[i]! * 0.004
        // The joint stops at its mechanical travel.
        if (Math.abs(joints[i]!) > jointTravelRad[i]!) { joints[i] = Math.sign(joints[i]!) * jointTravelRad[i]!; jointRates[i] = 0 }
      }
    }
    if (nowMs % 20 !== 0) continue
    const shotS = (nowMs - startMs) / 1000
    if (nowMs > startMs) tau = interruption ? tau + cameraPathClockRate(shotS - 0.01, interruption) * 0.02 : shotS
    if (endMs === null && tau >= plan.durationS) { endMs = nowMs; stopMs = endMs + k.settleAfterMs }
    const sample = plan.sample(Math.min(plan.durationS, tau))
    const holding = interruption !== null && cameraPathClockRate(shotS, interruption) === 0 && shotS > interruption.pauseAtS
    const estimate = flight.estimate
    if (estimate.localPosition && estimate.attitude) {
      const next = cinemaGoal(estimate.localPosition.positionM as SensorVector, estimate.attitude.quaternionWxyz as Quaternion, poiM, 0)
      const shot = nowMs >= startMs && (endMs === null || nowMs <= endMs)
      if (!next) { if (shot) goalUnavailableMs += 20; goal = null }
      else if (!withinCinemaTravel(next)) {
        if (shot) travelLimitedMs += 20
        goal = next.map((n, i) => Math.max(-jointTravelRad[i]!, Math.min(jointTravelRad[i]!, n))) as SensorVector
      }
      else goal = next
    }
    flight.control(nowMs, sample.positionM, sample.gimbal.yawRad)
    if (nowMs >= startMs && nowMs <= stopMs) {
      const truth = flight.truth
      const camera = multiplyQuaternion(multiplyQuaternion(truth.quaternionWxyz, cinemaJointQuaternion(joints)), neutralOptical)
      const axis = rotateBodyToNed(camera, [0, 0, 1]), toPoi = poiM.map((n, i) => n - truth.positionM[i]!) as SensorVector
      const cos = (axis[0] * toPoi[0] + axis[1] * toPoi[1] + axis[2] * toPoi[2]) / Math.hypot(...axis) / Math.hypot(...toPoi)
      rows.push({ atMs: nowMs, positionErrorM: Math.hypot(...truth.positionM.map((n, i) => n - sample.positionM[i]!)), pointingErrorRad: Math.acos(Math.max(-1, Math.min(1, cos))), accelerationMps2: [...truth.accelerationMps2] as SensorVector, jointsRad: [...joints] as SensorVector })
      if (holding) holdRows.push({ driftM: rows.at(-1)!.positionErrorM, pointingErrorRad: rows.at(-1)!.pointingErrorRad })
    }
    if (nowMs >= stopMs) break
  }
  if (endMs === null) throw new RangeError('Camera path flight did not finish')
  const finishedMs = endMs
  const moving = rows.filter(r => r.atMs <= finishedMs), max = (f: (r: typeof rows[number]) => number, from = rows) => Math.max(...from.map(f))
  // Realized horizontal acceleration and its 20 ms difference stand in for jerk; vertical includes thrust noise.
  const accelerations = moving.map(r => Math.hypot(r.accelerationMps2[0], r.accelerationMps2[1]))
  const jerks = moving.slice(1).map((r, i) => Math.hypot(r.accelerationMps2[0] - moving[i]!.accelerationMps2[0], r.accelerationMps2[1] - moving[i]!.accelerationMps2[1]) / 0.02)
  const sorted = (v: number[]) => [...v].sort((a, b) => a - b), p95 = (v: number[]) => sorted(v)[Math.floor(0.95 * (v.length - 1))]!
  const pointing = moving.map(r => r.pointingErrorRad)
  return {
    evidence: 'owned-camera-path-flight-simulation' as const, physicalFlightEnabled: false as const, feasible: true as const, case: chosen,
    model: cameraPathFlightModel, limits,
    plan: { lengthM: plan.lengthM, durationS: plan.durationS, peaks: plan.peaks },
    metrics: {
      positionErrorM: { max: max(r => r.positionErrorM, moving), final: rows.at(-1)!.positionErrorM },
      pointingErrorRad: { p95: p95(pointing), max: Math.max(...pointing), final: rows.at(-1)!.pointingErrorRad },
      horizontalAccelerationMps2: { p95: p95(accelerations), max: Math.max(...accelerations) },
      horizontalJerkMps3: { p95: p95(jerks), max: Math.max(...jerks) },
      maxJointRad: [0, 1, 2].map(i => max(r => Math.abs(r.jointsRad[i]!), moving)),
      /** Seconds of the shot with no gimbal goal, or with a goal clamped to joint travel. */
      goalUnavailableS: goalUnavailableMs / 1000, travelLimitedS: travelLimitedMs / 1000,
      shotS: (finishedMs - startMs) / 1000,
    },
    interruption: interruption && { ...interruption, rampS: k.interruptionRampS, holdSamples: holdRows.length, maxHoldDriftM: Math.max(...holdRows.map(r => r.driftM)), maxHoldPointingErrorRad: Math.max(...holdRows.map(r => r.pointingErrorRad)) },
  }
}
