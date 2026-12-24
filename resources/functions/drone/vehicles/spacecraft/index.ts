import type { VehicleMissionPlan, VehicleProfile } from '../types'
import type { SpacecraftPlantOptions } from './plant'
import { createSpacecraftController } from './controller'
import { createSpacecraftPlant, spacecraftThrusters } from './plant'
import { renderSpacecraftMeasurement } from './sensors'

export const spacecraftScenarios = ['nominal', 'floor-slope', 'thruster-closed', 'thruster-open', 'low-propellant', 'position-loss', 'sensor-loss', 'host-loss', 'rc-override', 'kill'] as const
export type SpacecraftScenario = typeof spacecraftScenarios[number]
/** Scenarios expected to reach the end of the route. The rest are expected to stop the mission. */
export const spacecraftCompletingScenarios: readonly SpacecraftScenario[] = ['nominal', 'floor-slope', 'thruster-closed']

const plants: Partial<Record<SpacecraftScenario, SpacecraftPlantOptions>> = {
  'floor-slope': { floorSlopeMps2: [0.003, -0.002] },
  'thruster-closed': { stuckClosed: 1, failsAtS: 5 },
  'thruster-open': { stuckOpen: 0, failsAtS: 12 },
  'low-propellant': { propellantKg: 0.045 },
}

export function createSpacecraftProfile(scenario: SpacecraftScenario = 'nominal'): VehicleProfile {
  if (!spacecraftScenarios.includes(scenario)) throw new RangeError('Unknown spacecraft scenario')
  const arrive = { acceptanceM: 0.15, maxArrivalSpeedMps: 0.06, settleMs: 1000, timeoutMs: 40000 }
  const mission: VehicleMissionPlan = {
    version: 2, vehicle: 'spacecraft', id: 'spacecraft-inspect-return', frame: 'LOCAL_NED', altitude: 'ORIGIN_RELATIVE_DOWN', terrain: 'DECLARED_MODEL_SURFACE',
    origin: { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 },
    fence: { radiusM: 5, minDownM: -1, maxDownM: 1 }, rallyM: [0, 0, 0],
    power: { availableWh: 30, maxW: 60, reservePercent: 30 }, start: 'start',
    tasks: [
      { id: 'start', kind: 'start', next: 'approach' },
      { id: 'approach', kind: 'waypoint', positionM: [3, 0, 0], ...arrive, next: 'inspect' },
      { id: 'inspect', kind: 'loiter', positionM: [3, 1.5, 0], ...arrive, next: 'depart' },
      { id: 'depart', kind: 'waypoint', positionM: [1.5, 1.5, 0], ...arrive, next: 'stop' },
      { id: 'stop', kind: 'stop', positionM: [0, 0, 0], ...arrive },
    ],
  }
  return {
    scenario, vehicle: 'spacecraft', name: 'Owned air-bearing free-flyer', evidence: 'modeled-vehicle-profile', physicalFlightEnabled: false,
    actuators: [...spacecraftThrusters.map(thruster => thruster.name), 'supply-valve'].map(name => ({ name, unit: 'normalized' as const, min: 0, max: 1, neutral: 0 })),
    authorityFence: { ...mission.fence }, mission, scenarios: spacecraftScenarios,
    createSession() {
      let sequence = 0
      return {
        createPlant: () => createSpacecraftPlant(plants[scenario]),
        createController: createSpacecraftController,
        renderMeasurement: (state, atMs, reference) => renderSpacecraftMeasurement(state, atMs, reference, ++sequence),
        // It turns to face the inspected object and keeps facing it on the way out.
        targetHeadingRad: taskId => taskId === 'inspect' || taskId === 'depart' ? Math.PI / 2 : 0,
      }
    },
    faults(name, atMs) {
      if (!spacecraftScenarios.includes(name as SpacecraftScenario)) throw new RangeError('Unknown spacecraft fault fixture')
      // Every loss happens on the first leg, while the vehicle is moving.
      return atMs < 8000 ? {} : { dropPosition: name === 'position-loss', dropVehicleSensor: name === 'sensor-loss', hostLost: name === 'host-loss', rcOverride: name === 'rc-override', kill: name === 'kill' }
    },
  }
}
export * from './controller'
export * from './plant'
export * from './sensors'
