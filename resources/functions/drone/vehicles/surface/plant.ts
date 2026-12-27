import type { VehiclePlant, VehiclePlantState } from '../types'
export const surfaceHull = { massKg: 30, yawInertiaKgM2: 8, linearDragNsM: 30, yawDragNms: 8, maxForceN: 50, maxYawMomentNm: 12, hullRadiusM: 0.45 } as const

/**
 * Declared hull motion for the opt-in sea model. Roll and pitch follow the local wave slope and heave
 * follows the local elevation, each as a damped second-order response. Keel draft and the capsize roll
 * angle bound grounding and capsize. These are modeled values, not a measured hull.
 */
export const surfaceHullMotion = Object.freeze({
  rollNaturalPeriodS: 1.8, rollDampingRatio: 0.15,
  pitchNaturalPeriodS: 1.4, pitchDampingRatio: 0.3,
  heaveNaturalPeriodS: 1.2, heaveDampingRatio: 0.4,
  keelDraftM: 0.35, capsizeRollRad: 0.9,
})

/** One linear deep-water wave component. `headingRad` is the NED direction the wave travels toward. */
export interface SurfaceWaveComponent { amplitudeM: number, periodS: number, headingRad: number, phaseRad: number }
export interface SurfaceSeaState { id: string, components: readonly SurfaceWaveComponent[] }

/** Declared sea states. Short chop stays inside the control envelope; the beam sea is near roll resonance. */
export const surfaceSeaStates = Object.freeze({
  'short-chop-v1': Object.freeze({ id: 'short-chop-v1', components: Object.freeze([
    Object.freeze({ amplitudeM: 0.04, periodS: 2.6, headingRad: Math.PI * 1.25, phaseRad: 0 }),
    Object.freeze({ amplitudeM: 0.02, periodS: 1.9, headingRad: Math.PI * 1.1, phaseRad: 1.3 }),
  ]) }),
  'beam-sea-v1': Object.freeze({ id: 'beam-sea-v1', components: Object.freeze([
    Object.freeze({ amplitudeM: 0.1, periodS: 1.8, headingRad: Math.PI / 2, phaseRad: 0 }),
  ]) }),
}) satisfies Record<string, SurfaceSeaState>

/** Bed depth below `LOCAL_HARBOUR_MODEL_DATUM`, metres, as a function of LOCAL_NED north and east. */
export type SurfaceBed = (northM: number, eastM: number) => number
export const surfaceWaterLevelAboveDatumM = 0.4
/** The retained harbour bed fixture. */
export const harbourBed: SurfaceBed = (northM, eastM) => 5 + 0.02 * northM + 0.01 * eastM
/** A shoal rising northward across the survey leg to a bank 0.5 m above datum. A level keel meets it at 5.125 m north. */
export const harbourShoalBed: SurfaceBed = northM => Math.max(-0.5, 2.0 - 0.4 * Math.max(0, northM))

/**
 * Opt-in hull dynamics. Each thruster axis follows its command as a first-order lag, and added mass
 * raises the effective surge and sway mass and yaw inertia in the body frame. Coriolis, Munk moment
 * and slamming are not modeled. Declared values, not a measured hull.
 */
export interface SurfaceHullDynamics { thrusterTimeConstantS: number, addedMassSurgeKg: number, addedMassSwayKg: number, addedYawInertiaKgM2: number }
/** A declared example: 0.25 s thrusters, 10% surge, 80% sway and 30% yaw added mass. */
export const surfaceHullDynamics: SurfaceHullDynamics = Object.freeze({ thrusterTimeConstantS: 0.25, addedMassSurgeKg: 3, addedMassSwayKg: 24, addedYawInertiaKgM2: 2.4 })
export interface SurfacePlantOptions { sea?: SurfaceSeaState, bed?: SurfaceBed, hull?: SurfaceHullDynamics }

const gravity = 9.80665
function validSea(sea: SurfaceSeaState) {
  return typeof sea.id === 'string' && sea.id.length > 0 && Array.isArray(sea.components) && sea.components.length > 0 && sea.components.length <= 8
    && sea.components.every(c => [c.amplitudeM, c.periodS, c.headingRad, c.phaseRad].every(Number.isFinite) && c.amplitudeM > 0 && c.amplitudeM <= 0.5 && c.periodS >= 1 && c.periodS <= 20)
}
function quaternion(roll: number, pitch: number, yaw: number): [number, number, number, number] {
  const cr = Math.cos(roll / 2), sr = Math.sin(roll / 2), cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2), cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2)
  return [cr * cp * cy + sr * sp * sy, sr * cp * cy - cr * sp * sy, cr * sp * cy + sr * cp * sy, cr * cp * sy - sr * sp * cy]
}

export function createSurfacePlant(options: SurfacePlantOptions = {}): VehiclePlant {
  const sea = options.sea, bed = options.bed
  if (sea !== undefined && !validSea(sea)) throw new RangeError('Invalid surface sea state')
  if (bed !== undefined && typeof bed !== 'function') throw new TypeError('Invalid surface bed')
  const hull = options.hull
  if (hull !== undefined && !(Number.isFinite(hull.thrusterTimeConstantS) && hull.thrusterTimeConstantS >= 0 && hull.thrusterTimeConstantS <= 5 && [hull.addedMassSurgeKg, hull.addedMassSwayKg, hull.addedYawInertiaKgM2].every(n => Number.isFinite(n) && n >= 0 && n <= 1000))) throw new RangeError('Invalid surface hull dynamics')
  const hullConfig = hull ? {
    thrusterTimeConstantS: hull.thrusterTimeConstantS,
    addedMassSurgeKg: hull.addedMassSurgeKg,
    addedMassSwayKg: hull.addedMassSwayKg,
    addedYawInertiaKgM2: hull.addedYawInertiaKgM2,
  } : undefined
  const applied = [0, 0, 0]
  // Calm water with no declared bed keeps the retained planar model exactly.
  const extended = sea !== undefined || bed !== undefined
  const waves = (sea?.components ?? []).map(c => ({ ...c, omega: 2 * Math.PI / c.periodS, k: (2 * Math.PI / c.periodS) ** 2 / gravity }))
  let n = 0, e = 0, vn = 0, ve = 0, yaw = 0, rate = 0, an = 0, ae = 0
  let t = 0, roll = 0, rollRate = 0, pitch = 0, pitchRate = 0, heave = 0, heaveRate = 0, heaveAcceleration = 0
  let grounded = false, capsized = false, underKeelM: number | null = null
  /** Elevation, slope and surface orbital velocity at a point, summed over components. */
  function sample(northM: number, eastM: number, atS: number) {
    let elevation = 0, slopeN = 0, slopeE = 0, orbitalN = 0, orbitalE = 0
    for (const w of waves) {
      const dn = Math.cos(w.headingRad), de = Math.sin(w.headingRad), phase = w.k * (dn * northM + de * eastM) - w.omega * atS + w.phaseRad
      elevation += w.amplitudeM * Math.cos(phase)
      const slope = -w.amplitudeM * w.k * Math.sin(phase)
      slopeN += slope * dn; slopeE += slope * de
      const orbital = w.amplitudeM * w.omega * Math.cos(phase)
      orbitalN += orbital * dn; orbitalE += orbital * de
    }
    return { elevation, slopeN, slopeE, orbitalN, orbitalE }
  }
  function snapshot(): VehiclePlantState {
    const surge = vn * Math.cos(yaw) + ve * Math.sin(yaw), sway = -vn * Math.sin(yaw) + ve * Math.cos(yaw)
    if (!extended) return { positionM: [n, e, 0], velocityMps: [vn, ve, 0], accelerationMps2: [an, ae, 0], quaternionWxyz: [Math.cos(yaw / 2), 0, 0, Math.sin(yaw / 2)], angularRateRadS: [0, 0, rate], onSurface: true, details: { surgeMps: surge, swayMps: sway } }
    // ZYX Euler rates to FRD body rates; `rate` is the yaw angle rate.
    const p = rollRate - rate * Math.sin(pitch), q = pitchRate * Math.cos(roll) + rate * Math.cos(pitch) * Math.sin(roll), r = -pitchRate * Math.sin(roll) + rate * Math.cos(pitch) * Math.cos(roll)
    return { positionM: [n, e, heave], velocityMps: [vn, ve, heaveRate], accelerationMps2: [an, ae, heaveAcceleration], quaternionWxyz: quaternion(roll, pitch, yaw), angularRateRadS: [p, q, r], onSurface: !capsized && !grounded,
      details: { surgeMps: surge, swayMps: sway, rollRad: roll, pitchRad: pitch, heaveDownM: heave, ...(underKeelM === null ? {} : { underKeelM }), grounded, capsized } }
  }
  /** Horizontal NED force to acceleration, with body-frame added mass when declared. */
  function accelerate(forceN: number, forceE: number) {
    if (!hullConfig) { an = forceN / surfaceHull.massKg; ae = forceE / surfaceHull.massKg; return }
    const c = Math.cos(yaw), s = Math.sin(yaw)
    const surge = (forceN * c + forceE * s) / (surfaceHull.massKg + hullConfig.addedMassSurgeKg), sway = (-forceN * s + forceE * c) / (surfaceHull.massKg + hullConfig.addedMassSwayKg)
    an = surge * c - sway * s; ae = surge * s + sway * c
  }
  const yawInertia = surfaceHull.yawInertiaKgM2 + (hullConfig?.addedYawInertiaKgM2 ?? 0)
  return { snapshot, step(command, dt, env) {
    if (command.length !== 3 || command.some(v => !Number.isFinite(v) || Math.abs(v) > 1) || !Number.isFinite(dt) || dt <= 0 || dt > 0.02 || [env.currentMps, env.windMps].some(v => v.length !== 3 || v.some(x => !Number.isFinite(x) || Math.abs(x) > 30))) throw new RangeError('Invalid surface actuator, environment or plant timestep')
    // Thrusters reach their command through a first-order lag when hull dynamics are declared.
    const blend = !hullConfig ? 1 : hullConfig.thrusterTimeConstantS === 0 ? 1 : 1 - Math.exp(-dt / hullConfig.thrusterTimeConstantS)
    for (let i = 0; i < 3; i++) applied[i] = !hullConfig ? command[i]! : applied[i]! + (command[i]! - applied[i]!) * blend
    const output = applied
    if (!extended) {
      const c = Math.cos(yaw), s = Math.sin(yaw), fx = output[0]! * surfaceHull.maxForceN, fy = output[1]! * surfaceHull.maxForceN
      // Linear current-relative hydrodynamic drag and weak wind-relative drag, planar calm water.
      accelerate(fx * c - fy * s - surfaceHull.linearDragNsM * (vn - env.currentMps[0]) + 0.2 * (env.windMps[0] - vn), fx * s + fy * c - surfaceHull.linearDragNsM * (ve - env.currentMps[1]) + 0.2 * (env.windMps[1] - ve))
      rate += (output[2]! * surfaceHull.maxYawMomentNm - surfaceHull.yawDragNms * rate) / yawInertia * dt
      vn += an * dt; ve += ae * dt; n += vn * dt; e += ve * dt; yaw += rate * dt
      if (![n, e, vn, ve, yaw, rate, an, ae].every(Number.isFinite)) throw new RangeError('Surface model diverged')
      return snapshot()
    }
    t += dt
    if (grounded || capsized) {
      // A grounded or capsized hull is held; no thrust, drag or wave response is modeled past that point.
      an = 0; ae = 0; vn = 0; ve = 0; rate = 0; heaveRate = 0; heaveAcceleration = 0; rollRate = 0; pitchRate = 0
      return snapshot()
    }
    const wave = sample(n, e, t), c = Math.cos(yaw), s = Math.sin(yaw)
    // Body thrust is horizontal only through the cosine of the tilt about its axis.
    const fx = output[0]! * surfaceHull.maxForceN * Math.cos(pitch), fy = output[1]! * surfaceHull.maxForceN * Math.cos(roll)
    const waterN = env.currentMps[0] + wave.orbitalN, waterE = env.currentMps[1] + wave.orbitalE
    accelerate(fx * c - fy * s - surfaceHull.linearDragNsM * (vn - waterN) + 0.2 * (env.windMps[0] - vn), fx * s + fy * c - surfaceHull.linearDragNsM * (ve - waterE) + 0.2 * (env.windMps[1] - ve))
    rate += (output[2]! * surfaceHull.maxYawMomentNm - surfaceHull.yawDragNms * rate) / yawInertia * dt
    // Wave-following equilibria: nose up when the surface rises ahead, starboard up when it rises to starboard.
    const slopeForward = wave.slopeN * c + wave.slopeE * s, slopeStarboard = -wave.slopeN * s + wave.slopeE * c
    const m = surfaceHullMotion
    const wr = 2 * Math.PI / m.rollNaturalPeriodS, wp = 2 * Math.PI / m.pitchNaturalPeriodS, wh = 2 * Math.PI / m.heaveNaturalPeriodS
    rollRate += (wr * wr * (-Math.atan(slopeStarboard) - roll) - 2 * m.rollDampingRatio * wr * rollRate) * dt
    pitchRate += (wp * wp * (Math.atan(slopeForward) - pitch) - 2 * m.pitchDampingRatio * wp * pitchRate) * dt
    heaveAcceleration = wh * wh * (-wave.elevation - heave) - 2 * m.heaveDampingRatio * wh * heaveRate
    heaveRate += heaveAcceleration * dt
    vn += an * dt; ve += ae * dt; n += vn * dt; e += ve * dt; yaw += rate * dt
    roll += rollRate * dt; pitch += pitchRate * dt; heave += heaveRate * dt
    if (bed) {
      const depth = bed(n, e)
      if (!Number.isFinite(depth)) throw new RangeError('Invalid surface bed depth')
      // Keel elevation above datum is water level minus heave (down positive) minus keel draft.
      underKeelM = depth + surfaceWaterLevelAboveDatumM - heave - m.keelDraftM
      if (underKeelM <= 0) grounded = true
    }
    if (Math.abs(roll) >= m.capsizeRollRad) capsized = true
    if (![n, e, vn, ve, yaw, rate, an, ae, roll, rollRate, pitch, pitchRate, heave, heaveRate, heaveAcceleration].every(Number.isFinite)) throw new RangeError('Surface model diverged')
    return snapshot()
  } }
}
