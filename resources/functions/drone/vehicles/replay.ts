import type { VehicleMeasurement } from './types'

/**
 * Shared vehicle measurement sequence and tamper/replay guard.
 * Eagerly snapshots accepted packets so subsequent in-place caller mutations cannot
 * match an already-mutated `lastMeasurement` and bypass replay checks.
 */
export function createVehicleReplayGuard(errorCode: string) {
  let reference: string | null = null
  let sequence = 0
  let capture = -Infinity
  let signature = ''
  return {
    check(measurement: VehicleMeasurement): void {
      const encoded = JSON.stringify(measurement)
      if (reference !== null) {
        if (measurement.reference !== reference) throw new Error(errorCode)
        if (measurement.sequence < sequence) throw new Error(errorCode)
        if (measurement.sequence === sequence) {
          if (encoded !== signature) throw new Error(errorCode)
          return
        }
        if (measurement.capturedAtMs <= capture) throw new Error(errorCode)
      }
      reference = measurement.reference
      sequence = measurement.sequence
      capture = measurement.capturedAtMs
      signature = encoded
    },
    get reference(): string | null { return reference },
  }
}
