import { createSimulatedLiftController } from './lift-controller'
import { allocateQuadX } from './allocation'
import { multirotorModel as model } from './model'

export type { SimulatedControlInput, SimulatedControlOutput } from './lift-controller'

/** Original quad-X model and tuning, on the shared simulation-only lift cascade. */
export function createSimulatedMultirotorController(options: { headingAlignment: 'initial-simulation-north', horizontalSpeedLimitMps?: number, rateGainScale?: number }, nominalMassKg: number = model.massKg) {
  // A rate gain scale exists for declared margin sweeps; the recorded profile is 1.
  const scale = options.rateGainScale ?? 1
  if (!Number.isFinite(scale) || scale < 0.25 || scale > 10) throw new RangeError('Invalid simulated rate gain scale')
  return createSimulatedLiftController(options, { massKg: nominalMassKg, gravityMps2: model.gravityMps2, rateScale: [scale, scale, scale], attitudeControl: 'quaternion-error-v1', allocate: allocateQuadX })
}
