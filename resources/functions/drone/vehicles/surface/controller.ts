import type { VehicleController, VehicleControllerContext, VehicleControlOutput, VehicleMeasurement } from '../types'
import { wrapAngleRad } from '../../internal/math'
import { qualifySurfaceMeasurement } from './sensors'
import { createVehicleControllerClock } from '../clock'
import { vehicleReference } from '../measurements'
import { surfaceHull, surfaceHullMotion } from './plant'
const clamp = (n: number, limit: number) => Math.max(-limit, Math.min(limit, n))
/**
 * Declared abort envelope. Roll and pitch limits sit well inside the modeled 0.9 rad capsize angle.
 * Under-keel clearance comes from the downward single beam only, so it sees the bed beneath the hull,
 * not ahead of it: this is an abort on shoaling water, not grounding avoidance.
 */
export const surfaceControlEnvelope = Object.freeze({ maxRollRad: 0.35, maxPitchRad: 0.3, minUnderKeelM: 0.4 })
export function createSurfaceController(): VehicleController {
  let reference: string | null = null, sequence = 0, lastMeasurement: VehicleMeasurement | null = null, signature: string | null = null, capture = -Infinity, latched = ''
  const clock = createVehicleControllerClock(60)
  function result(c: VehicleControllerContext, actuators: number[], reason: string, inhibited: boolean): VehicleControlOutput { return { kind: 'simulated-vehicle-control', vehicle: 'surface', atMs: c.nowMs, actuators: [...actuators], inhibited, reason, physicalFlightEnabled: false, boardOutputsInhibited: true } }
  return { step(c) {
    if (!clock.step(c.nowMs, c.enabled).ok) latched ||= 'surface-control-clock-gap'
    if (!c.enabled) return result(c, [0, 0, 0], latched || 'surface-authority-inhibited', true)
    if (latched) return result(c, [0, 0, 0], latched, true)
    if (!c.mission.targetM || !['running', 'paused'].includes(c.mission.state)) return result(c, [0, 0, 0], 'surface-no-active-target', true)
    try {
      const e = c.estimate, p = e.localPosition, a = e.attitude
      if (c.mission.vehicle !== 'surface' || e.physicalFlightEnabled !== false || !e.health.tilt || !e.health.localPosition || !p || !a || e.evidence !== 'fixture') throw new Error('surface-estimate-unavailable')
      if (!Array.isArray(c.mission.targetM) || c.mission.targetM.length !== 3 || !c.mission.targetM.every(Number.isFinite)) throw new Error('surface-target-invalid')
      const estimateReference = vehicleReference(e)
      const fresh = (at: number | null | undefined, max: number) => at !== null && at !== undefined && Number.isFinite(at) && at <= c.nowMs && c.nowMs - at <= max
      if (e.nowMs !== c.nowMs || !fresh(a.capturedAtMs, 60) || !fresh(p.capturedAtMs, 200) || !fresh(p.predictedToMs, 40) || p.positionM.length !== 3 || p.velocityMps.length !== 3 || [...p.positionM, ...p.velocityMps, ...a.eulerRad].some(v => !Number.isFinite(v))) throw new Error('surface-estimate-epoch')
      const m = qualifySurfaceMeasurement(c.measurement, c.nowMs, estimateReference)
      if (reference !== null && reference !== estimateReference) throw new Error('surface-estimate-reference-changed')
      if (reference !== null) {
        if (m.sequence < sequence) throw new Error('surface-sensor-replay')
        if (m.sequence === sequence) {
          signature ??= JSON.stringify(lastMeasurement)
          if (JSON.stringify(m) !== signature) throw new Error('surface-sensor-replay')
        }
        else if (m.capturedAtMs <= capture) throw new Error('surface-sensor-replay')
      }
      if (m.sequence !== sequence || reference === null) {
        reference = m.reference; sequence = m.sequence; lastMeasurement = m; signature = null; capture = m.capturedAtMs
      }
      const speed = Math.hypot(p.velocityMps[0]!, p.velocityMps[1]!), sensedSpeed = Number(m.values.speedMps)
      const clearance = Number(m.values.closestRangeM) - surfaceHull.hullRadiusM - 3 * Number(m.values.rangeSigmaM)
      // Conservative stop envelope, modeled acceleration guarantee 0.5 m/s², receipt + command reaction.
      if (clearance <= Math.max(speed, sensedSpeed) ** 2 + Math.max(speed, sensedSpeed) * 0.24 + 0.3) throw new Error('surface-collision-envelope')
      if (!m.values.onSurface || Math.abs(p.positionM[2]!) > 0.3 || speed > 2 || Math.abs(p.positionM[0]!) > 50 || Math.abs(p.positionM[1]!) > 50) throw new Error('surface-operating-envelope')
      const roll = a.eulerRad[0], pitch = a.eulerRad[1]
      if (Math.abs(roll) > surfaceControlEnvelope.maxRollRad || Math.abs(pitch) > surfaceControlEnvelope.maxPitchRad) throw new Error('surface-attitude-envelope')
      // Slant range projected by estimated tilt, less the keel that sits below the transducer.
      const underKeel = Number(m.values.travelTimeS) * Number(m.values.soundSpeedMps) / 2 * Math.cos(roll) * Math.cos(pitch) - (surfaceHullMotion.keelDraftM - Number(m.values.draftM))
      if (underKeel < surfaceControlEnvelope.minUnderKeelM) throw new Error('surface-under-keel-clearance')
      const dn = c.mission.targetM[0] - p.positionM[0]!, de = c.mission.targetM[1] - p.positionM[1]!, distance = Math.hypot(dn, de)
      const desiredSpeed = Math.min(0.7, distance * 0.8)
      const vn = distance > 1e-6 ? desiredSpeed * dn / distance : 0, ve = distance > 1e-6 ? desiredSpeed * de / distance : 0
      const fn = clamp(1.8 * (vn - p.velocityMps[0]!) + vn * 0.6, 1), fe = clamp(1.8 * (ve - p.velocityMps[1]!) + ve * 0.6, 1)
      const yaw = a.eulerRad[2], co = Math.cos(yaw), si = Math.sin(yaw), bearing = distance > 0.5 ? Math.atan2(de, dn) : yaw
      const error = wrapAngleRad(bearing - yaw)
      return result(c, [clamp(co * fn + si * fe, 1), clamp(-si * fn + co * fe, 1), clamp(error * 0.7 - Number(m.values.yawRateRadS) * 0.8, 0.6)], 'surface-station-keeping-track', false)
    }
    catch (error) { latched = error instanceof Error ? error.message : 'surface-sensor-fault'; return result(c, [0, 0, 0], latched, true) }
  } }
}
