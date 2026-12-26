import type { SimulationMath } from '../estimation/simulation-math'
import { createSimulatedLiftController } from './lift-controller'
import { allocateQuadX, allocateQuadXPriority } from './allocation'
import { multirotorModel as model } from './model'
import { lqrAxisGain } from './lqr'
import { createAxisMpc } from './mpc'

export type { SimulatedControlInput, SimulatedControlOutput } from './lift-controller'

/**
 * Quad-X allocation profiles. The recorded profile clips each motor. `priority-v1` keeps roll and
 * pitch, then collective, then yaw, and feeds delivered thrust back to the velocity integrators.
 */
export const multirotorAllocationProfiles = ['per-motor-clip-v1', 'priority-v1'] as const
export type MultirotorAllocationProfile = typeof multirotorAllocationProfiles[number]
/** Declared rate-loop disturbance observer: nominal inertia, 2 Hz estimate bandwidth, at most 0.15 N m cancelled per axis. */
export const rateDisturbanceObserver = Object.freeze({ cutoffHz: 2, limitNm: 0.15 })

/** Original quad-X model and tuning, on the shared simulation-only lift cascade. */
export function createSimulatedMultirotorController(options: { simulationMath?: SimulationMath, headingAlignment: 'initial-simulation-north', horizontalSpeedLimitMps?: number, rateGainScale?: number | readonly [number, number, number], allocation?: MultirotorAllocationProfile, disturbanceObserver?: 'rate-dob-v1', rateExcitation?: (nowMs: number) => [number, number, number], gainSchedule?: (nowMs: number) => { massKg: number, rateScale: [number, number, number], torqueTrimNm?: [number, number, number] }, attitudeControl?: 'quaternion-error-v1' | 'geometric-so3-v1' | 'lqr-v1' | 'mpc-v1' }, nominalMassKg: number = model.massKg) {
  // A rate gain scale exists for declared margin sweeps and recorded tuning; the recorded profile is 1.
  // A vector scales roll, pitch and yaw separately.
  const requested = options.rateGainScale ?? 1
  const scales = (typeof requested === 'number' ? [requested, requested, requested] : Array.isArray(requested) && requested.length === 3 ? [...requested] : []) as number[]
  if (scales.length !== 3 || scales.some(scale => !Number.isFinite(scale) || scale < 0.25 || scale > 10)) throw new RangeError('Invalid simulated rate gain scale')
  const allocation = options.allocation ?? 'per-motor-clip-v1'
  if (!multirotorAllocationProfiles.includes(allocation)) throw new RangeError('Invalid simulated allocation profile')
  const priority = allocation === 'priority-v1'
  if (options.disturbanceObserver !== undefined && options.disturbanceObserver !== 'rate-dob-v1') throw new RangeError('Invalid simulated disturbance observer')
  // Omitted keeps the recorded quaternion error law.
  const attitudeControl = options.attitudeControl ?? 'quaternion-error-v1'
  if (attitudeControl !== 'quaternion-error-v1' && attitudeControl !== 'geometric-so3-v1' && attitudeControl !== 'lqr-v1' && attitudeControl !== 'mpc-v1') throw new RangeError('Invalid simulated attitude control')
  if ((attitudeControl === 'lqr-v1' || attitudeControl === 'mpc-v1') && (options.rateExcitation !== undefined || options.disturbanceObserver !== undefined)) throw new RangeError('The LQR and MPC laws replace the rate PID, so they take no rate excitation or observer')
  if ((attitudeControl === 'lqr-v1' || attitudeControl === 'mpc-v1') && scales.some(scale => scale !== 1)) throw new RangeError('The LQR and MPC laws replace the rate PID, so they do not accept rateGainScale')
  let stateFeedback: { command(axis: number, state: readonly [number, number, number, number]): number, integralGain: number[], motorTimeConstantS: number, reset?: () => void } | null = null
  if (attitudeControl === 'lqr-v1') {
    const gains = (['roll', 'pitch', 'yaw'] as const).map(axis => lqrAxisGain(axis))
    stateFeedback = { command: (axis, x) => -gains[axis]!.reduce((sum, k, i) => sum + k * x[i]!, 0), integralGain: gains.map(k => k[3]), motorTimeConstantS: model.motorTimeConstantS }
  }
  else if (attitudeControl === 'mpc-v1') {
    const solvers = (['roll', 'pitch', 'yaw'] as const).map(axis => createAxisMpc(axis))
    stateFeedback = { command: (axis, x) => solvers[axis]!.solve(x), integralGain: (['roll', 'pitch', 'yaw'] as const).map(axis => lqrAxisGain(axis)[3]), motorTimeConstantS: model.motorTimeConstantS, reset: () => { for (const solver of solvers) solver.reset() } }
  }
  // The observer models torque from fixed inertia, so it is not combined with a scheduled rate output.
  if (options.disturbanceObserver !== undefined && options.gainSchedule !== undefined) throw new RangeError('A gain schedule is not combined with the disturbance observer')
  const observer = options.disturbanceObserver ? { disturbanceObserver: { inertiaKgM2: [...model.inertiaKgM2] as [number, number, number], motorTimeConstantS: model.motorTimeConstantS, ...rateDisturbanceObserver } } : {}
  return createSimulatedLiftController(options, { massKg: nominalMassKg, gravityMps2: model.gravityMps2, rateScale: scales as [number, number, number], attitudeControl: attitudeControl, ...(stateFeedback ? { stateFeedback } : {}), ...(attitudeControl === 'geometric-so3-v1' ? { inertiaKgM2: [...model.inertiaKgM2] as [number, number, number] } : {}), allocate: priority ? allocateQuadXPriority : allocateQuadX, thrustTracking: priority, ...observer, ...(options.rateExcitation ? { rateExcitation: options.rateExcitation } : {}), ...(options.gainSchedule ? { gainSchedule: options.gainSchedule } : {}) })
}

/**
 * Declared payload-state schedule: while a forward point load is attached, thrust uses the loaded mass
 * and the pitch and yaw rate outputs scale by the loaded inertia over the nominal one. The load adds its
 * reduced mass times the squared offset about the shared center of gravity; roll is unchanged for a load
 * on the forward axis. The load's weight acts `forwardM` ahead of the thrust center, so its pitch moment
 * is fed forward as a torque trim rather than left to the rate integral. The schedule switches on the
 * release acknowledgment, not on the release itself.
 */
export function payloadStateSchedule(load: { massKg: number, forwardM: number }, attached: (nowMs: number) => boolean) {
  if (!load || typeof load !== 'object' || !Number.isFinite(load.massKg) || load.massKg <= 0 || load.massKg > model.massKg
    || !Number.isFinite(load.forwardM) || Math.abs(load.forwardM) > 1 || typeof attached !== 'function') {
    throw new RangeError('Invalid payload state schedule input')
  }
  const reduced = load.massKg * model.massKg / (model.massKg + load.massKg), added = reduced * load.forwardM ** 2
  const torqueTrimNm: [number, number, number] = [0, load.massKg * model.gravityMps2 * load.forwardM, 0]
  const loaded = { massKg: model.massKg + load.massKg, torqueTrimNm, rateScale: [1, (model.inertiaKgM2[1]! + added) / model.inertiaKgM2[1]!, (model.inertiaKgM2[2]! + added) / model.inertiaKgM2[2]!] as [number, number, number] }
  const empty = { massKg: model.massKg, rateScale: [1, 1, 1] as [number, number, number] }
  return (nowMs: number) => attached(nowMs) ? loaded : empty
}
