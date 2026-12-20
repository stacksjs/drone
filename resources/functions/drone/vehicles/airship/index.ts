import type { VehicleMissionPlan, VehicleProfile } from '../types'
import { createAirshipController } from './controller'
import { airshipModel, createAirshipPlant } from './plant'
import { renderAirshipMeasurement } from './sensors'

export const airshipScenarios = ['nominal', 'headwind', 'gust', 'superheat', 'overpressure', 'position-loss', 'sensor-loss', 'host-loss', 'rc-override', 'kill'] as const
export type AirshipScenario = typeof airshipScenarios[number]
/** Scenarios whose modeled mission is expected to land at the origin; the rest are expected to stop. */
export const airshipCompletingScenarios: readonly AirshipScenario[] = ['nominal', 'headwind', 'gust', 'superheat']

/** Declared solar superheat schedules, K over ambient, from 15 s of plant time. */
const superheat: Partial<Record<AirshipScenario, number>> = { superheat: 10, overpressure: 25 }

export function createAirshipProfile(scenario: AirshipScenario = 'nominal'): VehicleProfile {
  if (!airshipScenarios.includes(scenario)) throw new RangeError('Unknown airship scenario')
  const cruise = { acceptanceM: 2, maxArrivalSpeedMps: 1.2, settleMs: 0, timeoutMs: 35000 }
  const mission: VehicleMissionPlan = {
    version: 2, vehicle: 'airship', id: 'airship-survey-return', frame: 'LOCAL_NED', altitude: 'ORIGIN_RELATIVE_DOWN', terrain: 'DECLARED_MODEL_SURFACE',
    origin: { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: airshipModel.originEllipsoidHeightM },
    fence: { radiusM: 120, minDownM: -40, maxDownM: 1 }, rallyM: [0, 0, -10],
    power: { availableWh: 30, maxW: 150, reservePercent: 30 }, start: 'start',
    tasks: [
      { id: 'start', kind: 'start', next: 'ascend' },
      { id: 'ascend', kind: 'takeoff', positionM: [0, 0, -10], acceptanceM: 1.5, maxArrivalSpeedMps: 0.6, settleMs: 0, timeoutMs: 30000, next: 'north' },
      { id: 'north', kind: 'waypoint', positionM: [30, 0, -12], ...cruise, next: 'east' },
      { id: 'east', kind: 'waypoint', positionM: [30, 20, -12], ...cruise, next: 'land' },
      { id: 'land', kind: 'land', positionM: [0, 0, 0], acceptanceM: 2.5, maxArrivalSpeedMps: 0.4, settleMs: 500, timeoutMs: 60000 },
    ],
  }
  return {
    scenario, vehicle: 'airship', name: 'Owned vectored-thrust helium airship', evidence: 'modeled-vehicle-profile', physicalFlightEnabled: false,
    actuators: [
      { name: 'port-propeller', unit: 'newton', min: -airshipModel.maximumPropellerThrustN, max: airshipModel.maximumPropellerThrustN, neutral: 0 },
      { name: 'starboard-propeller', unit: 'newton', min: -airshipModel.maximumPropellerThrustN, max: airshipModel.maximumPropellerThrustN, neutral: 0 },
      { name: 'vector-angle', unit: 'radian', min: -airshipModel.maximumVectorRad, max: airshipModel.maximumVectorRad, neutral: 0 },
      { name: 'stern-thruster', unit: 'newton', min: -airshipModel.maximumSternThrustN, max: airshipModel.maximumSternThrustN, neutral: 0 },
    ],
    authorityFence: { ...mission.fence }, mission, scenarios: airshipScenarios,
    createSession() {
      let sequence = 0
      const heat = superheat[scenario] ?? 0
      return {
        createPlant: () => createAirshipPlant({ superheatK: atS => atS >= 15 ? heat : 0 }),
        createController: createAirshipController,
        renderMeasurement: (state, atMs, reference) => renderAirshipMeasurement(state, atMs, reference, ++sequence),
      }
    },
    faults(name, atMs) {
      if (!airshipScenarios.includes(name as AirshipScenario)) throw new RangeError('Unknown airship fault fixture')
      if (atMs < 600) return {}
      const windMps: [number, number, number] = name === 'headwind' ? [-1.2, 0, 0] : name === 'gust' && atMs >= 17000 && atMs < 27000 ? [0, 2.5, 0] : [0, 0, 0]
      return { windMps, ...(atMs < 30000 ? {} : { dropPosition: name === 'position-loss', dropVehicleSensor: name === 'sensor-loss', hostLost: name === 'host-loss', rcOverride: name === 'rc-override', kill: name === 'kill' }) }
    },
  }
}
export * from './plant'
export * from './sensors'
export * from './controller'
