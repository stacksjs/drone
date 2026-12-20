import { createSimulatedLiftController } from './lift-controller'
import { allocateQuadX, allocateQuadXPriority } from './allocation'
import { multirotorModel as model } from './model'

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
export function createSimulatedMultirotorController(options: { headingAlignment: 'initial-simulation-north', horizontalSpeedLimitMps?: number, rateGainScale?: number, allocation?: MultirotorAllocationProfile, disturbanceObserver?: 'rate-dob-v1', rateExcitation?: (nowMs: number) => [number, number, number] }, nominalMassKg: number = model.massKg) {
  // A rate gain scale exists for declared margin sweeps; the recorded profile is 1.
  const scale = options.rateGainScale ?? 1
  if (!Number.isFinite(scale) || scale < 0.25 || scale > 10) throw new RangeError('Invalid simulated rate gain scale')
  const allocation = options.allocation ?? 'per-motor-clip-v1'
  if (!multirotorAllocationProfiles.includes(allocation)) throw new RangeError('Invalid simulated allocation profile')
  const priority = allocation === 'priority-v1'
  if (options.disturbanceObserver !== undefined && options.disturbanceObserver !== 'rate-dob-v1') throw new RangeError('Invalid simulated disturbance observer')
  const observer = options.disturbanceObserver ? { disturbanceObserver: { inertiaKgM2: [...model.inertiaKgM2] as [number, number, number], motorTimeConstantS: model.motorTimeConstantS, ...rateDisturbanceObserver } } : {}
  return createSimulatedLiftController(options, { massKg: nominalMassKg, gravityMps2: model.gravityMps2, rateScale: [scale, scale, scale], attitudeControl: 'quaternion-error-v1', allocate: priority ? allocateQuadXPriority : allocateQuadX, thrustTracking: priority, ...observer, ...(options.rateExcitation ? { rateExcitation: options.rateExcitation } : {}) })
}
