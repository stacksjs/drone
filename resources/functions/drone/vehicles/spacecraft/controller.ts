import type { VehicleController, VehicleControllerContext, VehicleControlOutput, VehicleMeasurement } from '../types'
import { spacecraftModel, spacecraftPropellantKg, spacecraftThrusters } from './plant'
import { createVehicleControllerClock } from '../clock'
import { vehicleReference } from '../measurements'
import { wrapAngleRad } from '../../internal/math'
import { qualifySpacecraftMeasurement } from './sensors'

const clamp = (n: number, limit: number) => Math.max(-limit, Math.min(limit, n))
const wrap = wrapAngleRad
const neutral = () => new Array<number>(9).fill(0)

/** Declared gains and bounds. */
export const spacecraftControl = Object.freeze({
  cruiseMps: 0.25,
  positionGain: 0.35,
  velocityGain: 1.2,
  yawGain: 1,
  yawDamping: 1.8,
  /** Share of each thruster pair kept for turning, so a long push cannot take away heading control. */
  yawShare: 0.5,
  horizontalRangeM: 8,
  maximumSpeedMps: 0.6,
  maximumYawRateRadS: 1.5,
  /** Gas kept back on top of twice what stopping needs. */
  reserveKg: 0.01,
  restMps: 0.02,
  restRadS: 0.05,
})

/** Gas that must remain so the vehicle can still stop. Nothing else can stop it. */
export function spacecraftStoppingKg(speedMps: number, yawRateRadS: number) {
  if (!Number.isFinite(speedMps) || speedMps < 0 || !Number.isFinite(yawRateRadS)) throw new RangeError('Invalid spacecraft stopping state')
  const m = spacecraftModel, impulseNs = (m.dryMassKg + m.propellantKg) * speedMps + m.yawInertiaKgM2 * Math.abs(yawRateRadS) / m.armM
  return 2 * impulseNs / (m.specificImpulseS * m.gravityMps2) + spacecraftControl.reserveKg
}

/** Average opening of each opposing pair, from -1 to 1, for a body force and yaw moment. Turning is served first. */
export function allocateSpacecraft(forwardN: number, rightN: number, yawNm: number): number[] {
  if (![forwardN, rightN, yawNm].every(Number.isFinite)) throw new RangeError('Invalid spacecraft wrench demand')
  const m = spacecraftModel, turn = clamp(yawNm / (4 * m.armM * m.thrustN), spacecraftControl.yawShare), room = 1 - Math.abs(turn)
  const forward = clamp(forwardN / (2 * m.thrustN), room), right = clamp(rightN / (2 * m.thrustN), room)
  return [forward + turn, forward - turn, right + turn, right - turn]
}

export function createSpacecraftController(): VehicleController {
  let reference: string | null = null, sequence = 0, lastMeasurement: VehicleMeasurement | null = null, signature: string | null = null, capture = -Infinity, latched = '', braking = false
  const clock = createVehicleControllerClock(60)
  // A valve is open for a whole control step or not at all. What a step could not deliver is carried over.
  const carried = spacecraftThrusters.map(() => 0)
  function result(c: VehicleControllerContext, actuators: number[], reason: string, inhibited: boolean): VehicleControlOutput {
    return { kind: 'simulated-vehicle-control', vehicle: 'spacecraft', atMs: c.nowMs, actuators, inhibited, reason, physicalFlightEnabled: false, boardOutputsInhibited: true }
  }
  return { step(c) {
    const tick = clock.step(c.nowMs, c.enabled)
    if (!tick.ok) latched ||= 'spacecraft-control-clock-gap'
    if (!c.enabled) {
      carried.fill(0)
      braking = false
      return result(c, neutral(), latched || 'spacecraft-authority-inhibited', true)
    }
    if (latched) return result(c, neutral(), latched, true)
    if (!c.mission.targetM || !['running', 'paused'].includes(c.mission.state)) return result(c, neutral(), 'spacecraft-no-active-target', true)
    try {
      const e = c.estimate, p = e.localPosition, a = e.attitude, k = spacecraftControl
      if (c.mission.vehicle !== 'spacecraft' || e.physicalFlightEnabled !== false || !e.health.tilt || !e.health.localPosition || !p || !a || e.evidence !== 'fixture') throw new Error('spacecraft-estimate-unavailable')
      const fresh = (at: number | null | undefined, max: number) => at !== null && at !== undefined && Number.isFinite(at) && at <= c.nowMs && c.nowMs - at <= max
      if (e.nowMs !== c.nowMs || !fresh(a.capturedAtMs, 60) || !fresh(p.capturedAtMs, 200) || !fresh(p.predictedToMs, 40) || [...p.positionM, ...p.velocityMps, ...a.eulerRad].some(v => !Number.isFinite(v))) throw new Error('spacecraft-estimate-epoch')
      const estimateReference = vehicleReference(e)
      const m = qualifySpacecraftMeasurement(c.measurement, c.nowMs, estimateReference)
      if (reference !== null && reference !== estimateReference) throw new Error('spacecraft-estimate-reference-changed')
      if (reference !== null) {
        if (m.sequence < sequence) throw new Error('spacecraft-sensor-replay')
        if (m.sequence === sequence) {
          signature ??= JSON.stringify(lastMeasurement)
          if (JSON.stringify(m) !== signature) throw new Error('spacecraft-sensor-replay')
        }
        else if (m.capturedAtMs <= capture) throw new Error('spacecraft-sensor-replay')
      }
      if (m.sequence !== sequence || reference === null) {
        reference = m.reference; sequence = m.sequence; lastMeasurement = m; signature = null; capture = m.capturedAtMs
      }
      const north = p.positionM[0]!, east = p.positionM[1]!, velocityN = p.velocityMps[0]!, velocityE = p.velocityMps[1]!, yaw = a.eulerRad[2], yawRate = (m.values.rateRadS as number[])[2]!
      const speed = Math.hypot(velocityN, velocityE)
      if (Math.hypot(north, east) > k.horizontalRangeM || speed > k.maximumSpeedMps || Math.abs(yawRate) > k.maximumYawRateRadS) throw new Error('spacecraft-operating-envelope')
      // Stop while there is still gas to stop with. Only then give up control.
      const gasKg = spacecraftPropellantKg(Number(m.values.tankPressurePa))
      braking ||= gasKg < spacecraftStoppingKg(speed, yawRate)
      if (braking && (speed <= k.restMps && Math.abs(yawRate) <= k.restRadS || gasKg <= 0)) throw new Error('spacecraft-propellant-reserve')
      if (!Array.isArray(c.mission.targetM) || c.mission.targetM.length !== 3 || !c.mission.targetM.every(Number.isFinite)) throw new Error('spacecraft-target-invalid')
      if (c.targetYawRad !== undefined && !Number.isFinite(c.targetYawRad)) throw new Error('spacecraft-target-yaw-invalid')
      const errorN = c.mission.targetM[0] - north, errorE = c.mission.targetM[1] - east, distance = Math.hypot(errorN, errorE)
      const scale = braking || distance < 1e-9 ? 0 : Math.min(k.cruiseMps, k.positionGain * distance) / distance
      const massKg = spacecraftModel.dryMassKg + gasKg, forceN = massKg * k.velocityGain * (errorN * scale - velocityN), forceE = massKg * k.velocityGain * (errorE * scale - velocityE)
      const yawError = braking ? 0 : wrap((c.targetYawRad ?? 0) - yaw), yawNm = spacecraftModel.yawInertiaKgM2 * (k.yawGain * yawError - k.yawDamping * yawRate)
      const pairs = allocateSpacecraft(forceN * Math.cos(yaw) + forceE * Math.sin(yaw), -forceN * Math.sin(yaw) + forceE * Math.cos(yaw), yawNm)
      const valves = neutral()
      valves[8] = 1
      if (tick.dtS > 0) {
        pairs.forEach((duty, i) => {
          for (const [thruster, share] of [[i, Math.max(0, duty)], [i + 4, Math.max(0, -duty)]] as const) {
            // Demand in the other direction cancels what this side still owed.
            carried[thruster] = share > 0 ? carried[thruster]! + share : 0
            if (carried[thruster]! >= 1) { carried[thruster] = carried[thruster]! - 1; valves[thruster] = 1 }
          }
        })
      }
      return result(c, valves, braking ? 'spacecraft-reserve-braking' : c.mission.state === 'paused' ? 'spacecraft-paused-hold' : 'spacecraft-thruster-track', false)
    }
    catch (error) { latched = error instanceof Error ? error.message : 'spacecraft-control-fault'; return result(c, neutral(), latched, true) }
  } }
}
