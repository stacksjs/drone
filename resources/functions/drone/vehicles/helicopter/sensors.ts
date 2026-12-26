import type { VehicleMeasurement, VehiclePlantState } from '../types'

const q = (n: number, step: number) => Math.round(n / step) * step

/** Only truth bridge: modeled ESC rotor speed and motor torque telemetry, plus skid contact. */
export function renderHelicopterMeasurement(state: VehiclePlantState, atMs: number, reference: string, sequence: number): VehicleMeasurement {
  const d = state.details
  return { version: 1, evidence: 'modeled-vehicle-sensors', vehicle: 'helicopter', sequence, reference, capturedAtMs: atMs, receivedAtMs: atMs + 40, values: {
    onSurface: state.onSurface,
    stopped: Math.hypot(...state.velocityMps) <= 0.1,
    rotorSpeedRadS: q(Number(d.rotorSpeedRadS), 0.1),
    motorTorqueNm: q(Number(d.motorTorqueNm), 0.01),
  } }
}

export function qualifyHelicopterMeasurement(m: VehicleMeasurement | null, nowMs: number, reference: string): VehicleMeasurement {
  const v = m?.values
  if (!m || !v || m.version !== 1 || m.evidence !== 'modeled-vehicle-sensors' || m.vehicle !== 'helicopter' || !Number.isSafeInteger(m.sequence) || m.sequence <= 0 || m.reference !== reference
    || !Number.isSafeInteger(nowMs) || nowMs < 0 || !Number.isSafeInteger(m.capturedAtMs) || m.capturedAtMs < 0 || !Number.isSafeInteger(m.receivedAtMs) || m.receivedAtMs - m.capturedAtMs !== 40 || m.receivedAtMs > nowMs || nowMs - m.capturedAtMs > 100
    || typeof v.onSurface !== 'boolean' || typeof v.stopped !== 'boolean') {
    throw new RangeError('helicopter-sensor-invalid')
  }
  for (const [key, low, high] of [['rotorSpeedRadS', 0, 300], ['motorTorqueNm', 0, 10]] as const) {
    const n = v[key]
    if (typeof n !== 'number' || !Number.isFinite(n) || n < low || n > high) throw new RangeError('helicopter-sensor-invalid')
  }
  return structuredClone(m)
}
