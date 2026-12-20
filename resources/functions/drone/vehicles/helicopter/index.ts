import type { VehicleMissionPlan, VehicleProfile } from '../types'
import { createHelicopterController } from './controller'
import { createHelicopterPlant, helicopterModel } from './plant'
import { renderHelicopterMeasurement } from './sensors'
import type { SwashplateProfile } from './swashplate'

export const helicopterScenarios = ['nominal', 'crosswind', 'power-droop', 'power-limit', 'rotor-sensor-loss', 'position-loss', 'host-loss', 'rc-override', 'kill', 'power-loss', 'autorotation'] as const
export type HelicopterScenario = typeof helicopterScenarios[number]
/** Scenarios whose modeled mission is expected to land at the origin; the rest are expected to stop. */
export const helicopterCompletingScenarios: readonly HelicopterScenario[] = ['nominal', 'crosswind', 'power-droop']

/** Declared motor power limits from 12 s of plant time, W. Cruise needs about 280 W at the nominal rotor speed. */
const powerLimitW: Partial<Record<HelicopterScenario, number>> = { 'power-droop': 250, 'power-limit': 200 }
/** Total motor power loss at 18 s: the retained response, and the opt-in autorotation response. */
const powerLossScenarios: readonly HelicopterScenario[] = ['power-loss', 'autorotation']

/** `swashplate` flies the controller through that head's servo allocation; omitted keeps direct blade pitch. */
export function createHelicopterProfile(scenario: HelicopterScenario = 'nominal', options: { swashplate?: SwashplateProfile } = {}): VehicleProfile {
  if (!helicopterScenarios.includes(scenario)) throw new RangeError('Unknown helicopter scenario')
  const move = { acceptanceM: 1, maxArrivalSpeedMps: 1, settleMs: 0, timeoutMs: 25000 }
  // The autorotation scenario cruises at 20 m: from the retained 8 m cruise the rotor cannot recover before the flare.
  const cruiseDownM = scenario === 'autorotation' ? -20 : -8
  const mission: VehicleMissionPlan = {
    version: 2, vehicle: 'helicopter', id: 'helicopter-survey-return', frame: 'LOCAL_NED', altitude: 'ORIGIN_RELATIVE_DOWN', terrain: 'DECLARED_MODEL_SURFACE',
    origin: { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 },
    fence: { radiusM: 60, minDownM: -25, maxDownM: 1 }, rallyM: [0, 0, -5],
    power: { availableWh: 120, maxW: 600, reservePercent: 30 }, start: 'start',
    tasks: [
      { id: 'start', kind: 'start', next: 'ascend' },
      { id: 'ascend', kind: 'takeoff', positionM: [0, 0, -5], ...move, maxArrivalSpeedMps: 0.5, next: 'north' },
      { id: 'north', kind: 'waypoint', positionM: [20, 0, cruiseDownM], ...move, next: 'east' },
      { id: 'east', kind: 'waypoint', positionM: [20, 15, cruiseDownM], ...move, next: 'land' },
      { id: 'land', kind: 'land', positionM: [0, 0, 0], acceptanceM: 1, maxArrivalSpeedMps: 0.4, settleMs: 500, timeoutMs: 40000 },
    ],
  }
  return {
    scenario, vehicle: 'helicopter', name: 'Owned single-rotor electric helicopter', evidence: 'modeled-vehicle-profile', physicalFlightEnabled: false,
    actuators: [
      { name: 'collective', unit: 'radian', min: helicopterModel.collectiveRad[0], max: helicopterModel.collectiveRad[1], neutral: 0 },
      { name: 'cyclic-forward', unit: 'radian', min: -helicopterModel.cyclicRad, max: helicopterModel.cyclicRad, neutral: 0 },
      { name: 'cyclic-right', unit: 'radian', min: -helicopterModel.cyclicRad, max: helicopterModel.cyclicRad, neutral: 0 },
      { name: 'tail-pitch', unit: 'radian', min: -helicopterModel.tailPitchRad, max: helicopterModel.tailPitchRad, neutral: 0 },
      { name: 'throttle', unit: 'normalized', min: 0, max: 1, neutral: 0 },
    ],
    authorityFence: { ...mission.fence }, mission, scenarios: helicopterScenarios,
    // A GNSS-only constant-velocity prediction rejects fixes during the hard vertical acceleration of an
    // unpowered entry, so the power loss scenarios fuse the modeled IMU into position.
    ...(powerLossScenarios.includes(scenario) ? { positionPrediction: 'fixture-imu' as const } : {}),
    createSession() {
      let sequence = 0
      return {
        createPlant: () => powerLossScenarios.includes(scenario)
          // Steep unpowered descent is outside momentum theory, so these use the empirical inflow model.
          ? createHelicopterPlant({ motorPowerW: atS => atS >= 18 ? 0 : helicopterModel.maximumMotorPowerW, inflow: 'empirical-descent-v1' })
          : createHelicopterPlant({ motorPowerW: atS => atS >= 12 && powerLimitW[scenario] !== undefined ? powerLimitW[scenario]! : helicopterModel.maximumMotorPowerW }),
        createController: () => createHelicopterController({ ...(scenario === 'autorotation' ? { powerLossResponse: 'autorotation-v1' as const } : {}), ...(options.swashplate ? { swashplate: options.swashplate } : {}) }),
        renderMeasurement: (state, atMs, reference) => renderHelicopterMeasurement(state, atMs, reference, ++sequence),
      }
    },
    faults(name, atMs) {
      if (!helicopterScenarios.includes(name as HelicopterScenario)) throw new RangeError('Unknown helicopter fault fixture')
      if (atMs < 600) return {}
      return { windMps: name === 'crosswind' ? [0, 3, 0] : [0, 0, 0], ...(atMs < 18000 ? {} : { dropPosition: name === 'position-loss', dropVehicleSensor: name === 'rotor-sensor-loss', hostLost: name === 'host-loss', rcOverride: name === 'rc-override', kill: name === 'kill' }) }
    },
  }
}
export * from './plant'
export * from './sensors'
export * from './controller'
export * from './swashplate'
