import type { VehicleMeasurement, VehiclePlantState } from '../types'

const q = (n: number, step: number) => Math.round(n / step) * step
/** Declared differential pressure limits: below the lower the envelope loses shape, above the upper it is overstressed. */
export const airshipEnvelopeLimits = Object.freeze({ minimumPa: 120, maximumPa: 1000 })

/** Only truth bridge: modeled 2-D sonic anemometer, envelope pressure, helium/ambient temperature, gyro and vectoring encoder. */
export function renderAirshipMeasurement(state: VehiclePlantState, atMs: number, reference: string, sequence: number): VehicleMeasurement {
  const d = state.details
  return { version: 1, evidence: 'modeled-vehicle-sensors', vehicle: 'airship', sequence, reference, capturedAtMs: atMs, receivedAtMs: atMs + 40, values: {
    onSurface: state.onSurface,
    stopped: Math.hypot(...state.velocityMps) <= 0.2,
    surgeAirspeedMps: q(Number(d.surgeAirspeedMps), 0.05),
    swayAirspeedMps: q(Number(d.swayAirspeedMps), 0.05),
    envelopePressurePa: q(Number(d.envelopePressurePa), 1),
    heliumTemperatureK: q(Number(d.heliumTemperatureK), 0.1),
    ambientTemperatureK: q(Number(d.ambientTemperatureK), 0.1),
    vectorRad: q(Number(d.vectorRad), 0.001),
    rateRadS: state.angularRateRadS.map(n => q(n, 0.0001)),
  } }
}

export function qualifyAirshipMeasurement(m: VehicleMeasurement | null, nowMs: number, reference: string): VehicleMeasurement {
  const v = m?.values
  if (!m || !v || m.version !== 1 || m.evidence !== 'modeled-vehicle-sensors' || m.vehicle !== 'airship' || !Number.isSafeInteger(m.sequence) || m.sequence <= 0 || m.reference !== reference
    || !Number.isSafeInteger(nowMs) || nowMs < 0 || !Number.isSafeInteger(m.capturedAtMs) || m.capturedAtMs < 0 || !Number.isSafeInteger(m.receivedAtMs) || m.receivedAtMs - m.capturedAtMs !== 40 || m.receivedAtMs > nowMs || nowMs - m.capturedAtMs > 100
    || typeof v.onSurface !== 'boolean' || typeof v.stopped !== 'boolean' || !Array.isArray(v.rateRadS) || v.rateRadS.length !== 3 || !v.rateRadS.every(Number.isFinite)) {
    throw new RangeError('airship-sensor-invalid')
  }
  for (const [key, low, high] of [['surgeAirspeedMps', -20, 20], ['swayAirspeedMps', -20, 20], ['envelopePressurePa', -5000, 5000], ['heliumTemperatureK', 150, 400], ['ambientTemperatureK', 150, 350], ['vectorRad', -1.6, 1.6]] as const) {
    const n = v[key]
    if (typeof n !== 'number' || !Number.isFinite(n) || n < low || n > high) throw new RangeError('airship-sensor-invalid')
  }
  return structuredClone(m)
}
