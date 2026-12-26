import type { VehicleMeasurement, VehiclePlantState } from '../types'

const q = (n: number, step: number) => Math.round(n / step) * step

/** Only truth bridge: tank pressure, supply valve switch, gyro and a floor contact switch. */
export function renderSpacecraftMeasurement(state: VehiclePlantState, atMs: number, reference: string, sequence: number): VehicleMeasurement {
  return { version: 1, evidence: 'modeled-vehicle-sensors', vehicle: 'spacecraft', sequence, reference, capturedAtMs: atMs, receivedAtMs: atMs + 40, values: {
    onSurface: state.onSurface,
    stopped: Math.hypot(...state.velocityMps) <= 0.02 && Math.abs(state.angularRateRadS[2]) <= 0.05,
    tankPressurePa: q(Number(state.details.tankPressurePa), 50_000),
    supplyValveOpen: Boolean(state.details.supplyValveOpen),
    rateRadS: state.angularRateRadS.map(n => q(n, 0.0001)),
  } }
}

export function qualifySpacecraftMeasurement(m: VehicleMeasurement | null, nowMs: number, reference: string): VehicleMeasurement {
  const v = m?.values, pressure = v?.tankPressurePa
  if (!m || !v || m.version !== 1 || m.evidence !== 'modeled-vehicle-sensors' || m.vehicle !== 'spacecraft' || !Number.isSafeInteger(m.sequence) || m.sequence <= 0 || m.reference !== reference
    || !Number.isSafeInteger(nowMs) || nowMs < 0 || !Number.isSafeInteger(m.capturedAtMs) || m.capturedAtMs < 0 || !Number.isSafeInteger(m.receivedAtMs) || m.receivedAtMs - m.capturedAtMs !== 40 || m.receivedAtMs > nowMs || nowMs - m.capturedAtMs > 100
    || typeof v.onSurface !== 'boolean' || typeof v.stopped !== 'boolean' || typeof v.supplyValveOpen !== 'boolean' || !Array.isArray(v.rateRadS) || v.rateRadS.length !== 3 || !v.rateRadS.every(Number.isFinite)
    || typeof pressure !== 'number' || !Number.isFinite(pressure) || pressure < 0 || pressure > 40_000_000) throw new RangeError('spacecraft-sensor-invalid')
  return structuredClone(m)
}
