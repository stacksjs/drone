import type { VehicleBatteryModel, VehiclePlant, VehiclePlantState } from '../types'
import { multirotorModel } from '../../controls/model'
import { electricalSupply } from '../electrical'

/** Fictional law. Induced power grows with thrust to the 1.5, so a heavier aircraft always draws more. */
export const multirotorElectricalModel = Object.freeze({ auxiliaryW: 12, rotorWPerN32: 4 })

export function multirotorElectricalLoad(motorsN: readonly number[]) {
  if (motorsN.length !== 4 || motorsN.some(n => !Number.isFinite(n) || n < 0 || n > multirotorModel.maxMotorThrustN)) throw new RangeError('Invalid fictional multirotor electrical load')
  return multirotorElectricalModel.auxiliaryW + motorsN.reduce((sum, n) => sum + multirotorElectricalModel.rotorWPerN32 * n ** 1.5, 0)
}
/** Every rotor at full thrust from the lowest declared source voltage. */
export const multirotorMaximumSourceW = Math.ceil(electricalSupply(multirotorElectricalLoad(Array.from({ length: 4 }, () => multirotorModel.maxMotorThrustN)), 0).sourceW)
export function multirotorBatteryModel(capacityWh: number): VehicleBatteryModel {
  if (!Number.isFinite(capacityWh) || capacityWh < 0.01 || capacityWh > 10000) throw new RangeError('Invalid fictional multirotor battery capacity')
  return Object.freeze({ evidence: 'modeled-vehicle-battery-v1' as const, capacityWh, maximumSourceW: multirotorMaximumSourceW })
}

/** Charge the pack from the motors' actual lagged thrust, including any carried load they support. */
export function createElectricalMultirotorPlant(plant: VehiclePlant, capacityWh: number): VehiclePlant {
  if (!Number.isFinite(capacityWh) || capacityWh <= 0 || capacityWh > 10000) throw new RangeError('Invalid fictional multirotor battery')
  let usedWh = 0, cutoff = false
  function supply(state: VehiclePlantState) {
    const loadW = multirotorElectricalLoad([0, 1, 2, 3].map(i => state.details[`motor${i}N`] as number))
    return { loadW, ...electricalSupply(usedWh >= capacityWh ? 0 : loadW, 1 - usedWh / capacityWh) }
  }
  function describe(state: VehiclePlantState): VehiclePlantState {
    const { loadW, sourceW, currentA, terminalV } = supply(state)
    return { ...state, details: { ...state.details, batteryCapacityWh: capacityWh, batteryEnergyUsedWh: usedWh, batteryRemainingWh: capacityWh - usedWh, batteryLoadPowerW: usedWh >= capacityWh ? 0 : loadW, batterySourcePowerW: sourceW, batteryCurrentA: currentA, batteryTerminalV: terminalV, batteryCutoff: cutoff } }
  }
  return {
    snapshot: () => describe(plant.snapshot()),
    step(actuators, dtS, environment) {
      if (!Number.isFinite(dtS) || dtS <= 0 || dtS > 0.1) throw new RangeError('Invalid electrical multirotor step interval')
      // Stop the motors one full-power step early, so the pack can never supply energy it does not hold.
      const nextCutoff = cutoff || capacityWh - usedWh < multirotorMaximumSourceW * dtS / 3600
      const state = plant.step(nextCutoff ? [0, 0, 0, 0] : actuators, dtS, environment)
      cutoff = nextCutoff
      usedWh = Math.min(capacityWh, usedWh + supply(state).sourceW * dtS / 3600)
      return describe(state)
    },
  }
}
