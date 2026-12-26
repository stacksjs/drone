import type { SensorVector } from '../../sensors/types'
import type { VehicleEnvironment, VehiclePlant, VehiclePlantState } from '../types'

/**
 * Fictional free-flyer on an air-bearing floor, experimentally unqualified.
 *
 * Laboratories test spacecraft control this way: the vehicle floats on air cushions over a flat floor and
 * moves without friction in two directions and yaw. Eight on/off cold-gas thrusters are its only actuators.
 * Nothing slows it down, so closing every valve leaves it moving. This is not a model of orbit.
 */
export const spacecraftModel = Object.freeze({
  dryMassKg: 16,
  yawInertiaKgM2: 0.3,
  thrustN: 1.5,
  /** Distance of each thruster's line of action from the centre of mass. */
  armM: 0.12,
  specificImpulseS: 60,
  gravityMps2: 9.80665,
  propellantKg: 0.2,
  tankVolumeM3: 0.00056,
  gasConstant: 287.05,
  tankTemperatureK: 293.15,
  /** Below this tank pressure the regulator can no longer hold full thrust. */
  regulatorPa: 1_000_000,
  /** Thrust builds and decays through the valve and nozzle. */
  thrustTimeConstantS: 0.006,
})

/** Body force direction and the sign of the yaw moment. Entries `i` and `i + 4` are exact opposites. */
export const spacecraftThrusters = Object.freeze([
  { name: 'forward-port', forward: 1, right: 0, yaw: 1 },
  { name: 'forward-starboard', forward: 1, right: 0, yaw: -1 },
  { name: 'right-front', forward: 0, right: 1, yaw: 1 },
  { name: 'right-rear', forward: 0, right: 1, yaw: -1 },
  { name: 'back-port', forward: -1, right: 0, yaw: -1 },
  { name: 'back-starboard', forward: -1, right: 0, yaw: 1 },
  { name: 'left-front', forward: 0, right: -1, yaw: -1 },
  { name: 'left-rear', forward: 0, right: -1, yaw: 1 },
] as const)

export const spacecraftTankPressurePa = (propellantKg: number) => {
  if (!Number.isFinite(propellantKg) || propellantKg < 0) throw new RangeError('Invalid spacecraft propellant mass')
  return propellantKg * spacecraftModel.gasConstant * spacecraftModel.tankTemperatureK / spacecraftModel.tankVolumeM3
}
export const spacecraftPropellantKg = (pressurePa: number) => {
  if (!Number.isFinite(pressurePa) || pressurePa < 0) throw new RangeError('Invalid spacecraft tank pressure')
  return pressurePa * spacecraftModel.tankVolumeM3 / (spacecraftModel.gasConstant * spacecraftModel.tankTemperatureK)
}

/** Eight thruster valves, then the supply valve that isolates all of them. A valve is open or closed. */
export function validateSpacecraftActuators(input: unknown): asserts input is number[] {
  if (!Array.isArray(input) || input.length !== 9 || !input.every(n => n === 0 || n === 1)) throw new RangeError('Invalid modeled spacecraft valves')
}

export interface SpacecraftPlantOptions {
  propellantKg?: number
  /** Downhill acceleration of an imperfectly level floor, north and east. */
  floorSlopeMps2?: [number, number]
  /** Valves that stop following their command at `failsAtS`. */
  stuckOpen?: number
  stuckClosed?: number
  failsAtS?: number
}

export function createSpacecraftPlant(options: SpacecraftPlantOptions = {}): VehiclePlant {
  const m = spacecraftModel, { propellantKg = m.propellantKg, floorSlopeMps2: rawSlope = [0, 0], stuckOpen, stuckClosed, failsAtS = 0 } = options
  if (!Number.isFinite(propellantKg) || propellantKg < 0 || propellantKg > m.propellantKg || !Array.isArray(rawSlope) || rawSlope.length !== 2 || !rawSlope.every(n => Number.isFinite(n) && Math.abs(n) <= 0.05) || !Number.isFinite(failsAtS) || failsAtS < 0
    || [stuckOpen, stuckClosed].some(n => n !== undefined && (!Number.isInteger(n) || n < 0 || n > 7))
    || (stuckOpen !== undefined && stuckOpen === stuckClosed)) throw new RangeError('Invalid modeled spacecraft configuration')
  const slope: readonly [number, number] = [rawSlope[0]!, rawSlope[1]!]
  let north = 0, east = 0, yaw = 0, velocityN = 0, velocityE = 0, rate = 0, gasKg = propellantKg, atS = 0, supply = 0
  let accelerationN = 0, accelerationE = 0
  const thrust = spacecraftThrusters.map(() => 0)
  function snapshot(): VehiclePlantState {
    return {
      positionM: [north, east, 0], velocityMps: [velocityN, velocityE, 0], accelerationMps2: [accelerationN, accelerationE, 0],
      quaternionWxyz: [Math.cos(yaw / 2), 0, 0, Math.sin(yaw / 2)], angularRateRadS: [0, 0, rate], onSurface: true,
      details: { propellantKg: gasKg, tankPressurePa: spacecraftTankPressurePa(gasKg), supplyValveOpen: supply === 1, openThrusters: thrust.filter(n => n > m.thrustN / 2).length, yawRad: yaw },
    }
  }
  return {
    snapshot,
    step(valves: number[], dtS: number, environment: VehicleEnvironment) {
      validateSpacecraftActuators(valves)
      if (!Number.isFinite(dtS) || dtS <= 0 || dtS > 0.01 || ![...environment.windMps, ...environment.currentMps].every(Number.isFinite)) throw new RangeError('Invalid modeled spacecraft step')
      atS += dtS
      supply = valves[8]!
      const failed = atS >= failsAtS, available = supply && gasKg > 0 ? m.thrustN * Math.min(1, spacecraftTankPressurePa(gasKg) / m.regulatorPa) : 0
      const blend = 1 - Math.exp(-dtS / m.thrustTimeConstantS), massKg = m.dryMassKg + gasKg
      let forward = 0, right = 0, moment = 0, total = 0
      spacecraftThrusters.forEach((_, i) => {
        const open = failed && i === stuckOpen ? 1 : failed && i === stuckClosed ? 0 : valves[i]!
        thrust[i] = gasKg <= 0 ? 0 : thrust[i]! + (open * available - thrust[i]!) * blend
        total += thrust[i]!
      })
      const maxImpulseN = gasKg * m.specificImpulseS * m.gravityMps2 / dtS
      const impulseScale = total > maxImpulseN && total > 0 ? maxImpulseN / total : 1
      if (impulseScale < 1) {
        for (let i = 0; i < thrust.length; i++) thrust[i] = thrust[i]! * impulseScale
        total *= impulseScale
      }
      spacecraftThrusters.forEach((thruster, i) => {
        forward += thruster.forward * thrust[i]!; right += thruster.right * thrust[i]!; moment += thruster.yaw * m.armM * thrust[i]!
      })
      gasKg = Math.max(0, gasKg - total * dtS / (m.specificImpulseS * m.gravityMps2))
      accelerationN = (forward * Math.cos(yaw) - right * Math.sin(yaw)) / massKg + slope[0]
      accelerationE = (forward * Math.sin(yaw) + right * Math.cos(yaw)) / massKg + slope[1]
      velocityN += accelerationN * dtS; velocityE += accelerationE * dtS; rate += moment / m.yawInertiaKgM2 * dtS
      north += velocityN * dtS; east += velocityE * dtS; yaw += rate * dtS
      if (![north, east, yaw, velocityN, velocityE, rate, gasKg, accelerationN, accelerationE].every(Number.isFinite)) throw new RangeError('Spacecraft model diverged')
      return snapshot()
    },
  }
}

/** Body force and yaw moment of a set of fully open valves. */
export function spacecraftWrench(valves: number[]): { forceN: SensorVector, yawNm: number } {
  validateSpacecraftActuators(valves)
  const sum = (pick: (thruster: typeof spacecraftThrusters[number]) => number) => spacecraftThrusters.reduce((total, thruster, i) => total + valves[8]! * valves[i]! * pick(thruster) * spacecraftModel.thrustN, 0)
  return { forceN: [sum(t => t.forward), sum(t => t.right), 0], yawNm: sum(t => t.yaw) * spacecraftModel.armM }
}
