import type { VehiclePlantState } from './types'

/** Fictional pack shared by the electrical profiles. Not identified cell, motor or thermal behavior. */
export const fictionalPack = Object.freeze({ fullOpenCircuitV: 24, emptyOpenCircuitV: 20, resistanceOhm: 0.04 })

/** Stable low-current solution of P=VI with a declared series resistance. No regeneration. */
export function electricalSupply(loadW: number, remainingFraction: number, vehicle = '') {
  const name = vehicle ? `fictional ${vehicle}` : 'fictional'
  if (!Number.isFinite(loadW) || loadW < 0 || !Number.isFinite(remainingFraction) || remainingFraction < 0 || remainingFraction > 1) throw new RangeError(`Invalid ${name} electrical supply`)
  const openCircuitV = fictionalPack.emptyOpenCircuitV + (fictionalPack.fullOpenCircuitV - fictionalPack.emptyOpenCircuitV) * remainingFraction
  const discriminant = openCircuitV ** 2 - 4 * fictionalPack.resistanceOhm * loadW
  if (discriminant < 0) throw new RangeError(`Fictional${vehicle ? ` ${vehicle}` : ''} electrical demand exceeds supply`)
  const currentA = 2 * loadW / (openCircuitV + Math.sqrt(discriminant))
  return { currentA, terminalV: openCircuitV - currentA * fictionalPack.resistanceOhm, sourceW: openCircuitV * currentA }
}

/** Sensor synthesis only: energy rounds upward, so quantization cannot invent capacity. */
export function renderElectricalMeasurement(state: VehiclePlantState): Record<string, number | boolean> {
  if (!Object.hasOwn(state.details, 'batteryCapacityWh')) return {}
  const value = state.details
  const round = (name: string) => Math.round((value[name] as number) * 1000) / 1000
  return { batteryCapacityWh: value.batteryCapacityWh!, batteryEnergyUsedWh: Math.min(value.batteryCapacityWh as number, Math.ceil((value.batteryEnergyUsedWh as number) * 1000000) / 1000000), batterySourcePowerW: Math.ceil((value.batterySourcePowerW as number) * 1000) / 1000,
    batteryLoadPowerW: round('batteryLoadPowerW'), batteryCurrentA: round('batteryCurrentA'), batteryTerminalV: round('batteryTerminalV'), batteryCutoff: value.batteryCutoff! }
}
