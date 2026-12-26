import type { SensorVector } from '../../sensors/types'
import type { VehicleController, VehicleControllerContext, VehicleControlOutput, VehicleMeasurement } from '../types'
import { wrapAngleRad } from '../../internal/math'
import { airshipHeliumMassKg, airshipModel, isaAtmosphere } from './plant'
import { createVehicleControllerClock } from '../clock'
import { vehicleReference } from '../measurements'
import { airshipEnvelopeLimits, qualifyAirshipMeasurement } from './sensors'

const clamp = (n: number, limit: number) => Math.max(-limit, Math.min(limit, n))
const wrap = wrapAngleRad

/** Declared gains and bounds. The vehicle is pendulum stable in roll and pitch, so only yaw is actively controlled. */
export const airshipControl = Object.freeze({
  climbMps: 1,
  descentMps: 0.8,
  touchdownMps: 0.3,
  cruiseMps: 2,
  maximumAirspeedMps: 4.5,
  calmWindMps: 0.5,
  windFilterS: 3,
  dragFeedforwardNs2M2: 0.09,
  verticalGain: 0.4,
  velocityGain: 0.8,
  heaveGain: 0.6,
  vectorTravelCost: 0.3,
  heavinessGain: 2,
  heavinessLimitN: 6,
  yawGain: 3,
  yawDamping: 4,
  yawTorqueLimitNm: 6,
  turnErrorRad: 0.6,
  minimumYawLeverM: 0.6,
  turnInRadiusM: 3,
  maximumHorizontalSpeedMps: 6,
  maximumHeightM: 60,
  horizontalRangeM: 200,
})

export function createAirshipController(): VehicleController {
  let reference: string | null = null, sequence = 0, lastMeasurement: VehicleMeasurement | null = null, signature: string | null = null, capture = -Infinity, latched = ''
  const clock = createVehicleControllerClock(60)
  // Adaptive heaviness: the upward force the vehicle currently needs, learned from vertical velocity error.
  let heavinessN = 0, holdYaw: number | null = null
  const windMps: [number, number] = [0, 0]
  const mass = airshipModel.structureMassKg + airshipHeliumMassKg
  const displaced = isaAtmosphere(airshipModel.originEllipsoidHeightM).densityKgM3 * airshipModel.envelopeVolumeM3
  const surgeMass = mass + airshipModel.addedMassCoefficients[0] * displaced, heaveMass = mass + airshipModel.addedMassCoefficients[1] * displaced
  function result(c: VehicleControllerContext, actuators: number[], reason: string, inhibited: boolean): VehicleControlOutput {
    return { kind: 'simulated-vehicle-control', vehicle: 'airship', atMs: c.nowMs, actuators: [...actuators], inhibited, reason, physicalFlightEnabled: false, boardOutputsInhibited: true }
  }
  return { step(c) {
    const neutral = [0, 0, 0, 0]
    const tick = clock.step(c.nowMs, c.enabled)
    if (!tick.ok) latched ||= 'airship-control-clock-gap'
    const dt = tick.dtS
    if (!c.enabled) {
      heavinessN = 0; holdYaw = null; windMps[0] = 0; windMps[1] = 0
      return result(c, neutral, latched || 'airship-authority-inhibited', true)
    }
    if (latched) return result(c, neutral, latched, true)
    if (!c.mission.targetM || !['running', 'paused'].includes(c.mission.state)) return result(c, neutral, 'airship-no-active-target', true)
    try {
      const e = c.estimate, p = e.localPosition, a = e.attitude
      if (c.mission.vehicle !== 'airship' || e.physicalFlightEnabled !== false || !e.health.tilt || !e.health.localPosition || !p || !a || e.evidence !== 'fixture') throw new Error('airship-estimate-unavailable')
      const fresh = (at: number | null | undefined, max: number) => at !== null && at !== undefined && Number.isFinite(at) && at <= c.nowMs && c.nowMs - at <= max
      if (e.nowMs !== c.nowMs || !fresh(a.capturedAtMs, 60) || !fresh(p.capturedAtMs, 200) || !fresh(p.predictedToMs, 40) || [...p.positionM, ...p.velocityMps, ...a.eulerRad].some(v => !Number.isFinite(v))) throw new Error('airship-estimate-epoch')
      const estimateReference = vehicleReference(e)
      const m = qualifyAirshipMeasurement(c.measurement, c.nowMs, estimateReference)
      if (reference !== null && reference !== estimateReference) throw new Error('airship-estimate-reference-changed')
      if (reference !== null) {
        if (m.sequence < sequence) throw new Error('airship-sensor-replay')
        if (m.sequence === sequence) {
          signature ??= JSON.stringify(lastMeasurement)
          if (JSON.stringify(m) !== signature) throw new Error('airship-sensor-replay')
        }
        else if (m.capturedAtMs <= capture) throw new Error('airship-sensor-replay')
      }
      if (m.sequence !== sequence || reference === null) {
        reference = m.reference; sequence = m.sequence; lastMeasurement = m; signature = null; capture = m.capturedAtMs
      }
      const pressure = Number(m.values.envelopePressurePa)
      // An overstressed or slack envelope is not a control problem; thrust stops and the fault latches.
      if (pressure > airshipEnvelopeLimits.maximumPa || pressure < airshipEnvelopeLimits.minimumPa) throw new Error('airship-envelope-pressure')
      const k = airshipControl, [pn, pe, pd] = p.positionM as SensorVector, [vn, ve, vd] = p.velocityMps as SensorVector
      if (-pd > k.maximumHeightM || Math.hypot(pn, pe) > k.horizontalRangeM || Math.hypot(vn, ve) > k.maximumHorizontalSpeedMps) throw new Error('airship-operating-envelope')
      const target = c.mission.targetM
      if (!Array.isArray(target) || target.length !== 3 || !target.every(Number.isFinite)) throw new Error('airship-target-invalid')
      const horizontalM = Math.hypot(target[0] - pn, target[1] - pe)
      // Vertical: commanded rate from height error, adaptive heaviness for the static force. Climbs start at
      // once, descents only over the target, so a landing never ends short and slides home.
      const downM = target[2] > pd && horizontalM > k.turnInRadiusM ? pd : target[2]
      const landing = target[2] >= 0 && downM === target[2]
      const vdCommand = Math.max(landing ? k.touchdownMps : -k.climbMps, Math.min(k.descentMps, k.verticalGain * (downM - pd)))
      const vdError = vdCommand - vd
      const grounded = m.values.onSurface === true && target[2] >= 0
      if (!grounded) heavinessN = clamp(heavinessN - k.heavinessGain * vdError * dt, k.heavinessLimitN)
      const upN = heavinessN - heaveMass * k.heaveGain * vdError
      // Wind is ground velocity minus the anemometer's air velocity rotated to NED, filtered against gusts and turns.
      const yaw = a.eulerRad[2], c0 = Math.cos(yaw), s0 = Math.sin(yaw), airSurge = Number(m.values.surgeAirspeedMps), airSway = Number(m.values.swayAirspeedMps)
      if (!grounded) {
        const blend = 1 - Math.exp(-dt / k.windFilterS)
        windMps[0] += (vn - (airSurge * c0 - airSway * s0) - windMps[0]) * blend; windMps[1] += (ve - (airSurge * s0 + airSway * c0) - windMps[1]) * blend
      }
      // Transit: fly the air velocity that yields the commanded ground track, so the hull crabs into crosswind.
      // Hold: point upwind, or keep the arrival heading in calm air, and trim position on surge and sway.
      const dn = target[0] - pn, de = target[1] - pe, distance = Math.hypot(dn, de), wind = Math.hypot(...windMps)
      if (distance > k.turnInRadiusM) holdYaw = null
      else holdYaw ??= yaw
      const groundSpeed = Math.min(k.cruiseMps, 0.35 * distance), scale = distance > 1e-6 ? groundSpeed / distance : 0
      const airN = dn * scale - windMps[0], airE = de * scale - windMps[1], airspeed = Math.min(k.maximumAirspeedMps, Math.hypot(airN, airE))
      const yawTarget = holdYaw === null ? (airspeed > 0.3 ? Math.atan2(airE, airN) : yaw) : wind > k.calmWindMps ? Math.atan2(-windMps[1], -windMps[0]) : holdYaw
      const yawError = wrap(yawTarget - yaw), alongTrack = dn * c0 + de * s0, surge = vn * c0 + ve * s0
      // Fins weathercock the hull into the relative wind, so turns happen slowly or not at all at speed.
      const heading = Math.max(0, 1 - (yawError / k.turnErrorRad) ** 2)
      const forwardN = holdYaw === null
        ? surgeMass * k.velocityGain * (airspeed * heading - airSurge) + k.dragFeedforwardNs2M2 * (airspeed * heading) ** 2
        : surgeMass * k.velocityGain * (clamp(0.35 * alongTrack, 0.5) - surge) + k.dragFeedforwardNs2M2 * airSurge * Math.abs(airSurge)
      // Vector the propellers toward the requested body force; thrust follows the measured servo angle.
      // Two angles give the same force line with opposite thrust signs; keep the one nearer the servo.
      const measured = Number(m.values.vectorRad), forward = Math.atan2(upN, forwardN)
      const reverse = forward > 0 ? forward - Math.PI : forward + Math.PI
      // Each clamped candidate costs its force direction error plus servo travel, which gives hysteresis at the stops.
      const score = (exact: number) => { const n = clamp(exact, airshipModel.maximumVectorRad); return { n, cost: Math.abs(n - exact) + k.vectorTravelCost * Math.abs(n - measured) } }
      const choices = [score(forward), score(reverse)], vectorCommand = (choices[0]!.cost <= choices[1]!.cost ? choices[0]! : choices[1]!).n
      const totalN = forwardN * Math.cos(measured) + upN * Math.sin(measured)
      const yawRate = (m.values.rateRadS as number[])[2]!
      const torque = clamp(k.yawGain * yawError - k.yawDamping * yawRate, k.yawTorqueLimitNm)
      // Differential propeller thrust yaws only while the vector leaves a lever; otherwise the stern thruster yaws.
      // With a lever, the stern thruster nulls measured sideslip in transit or cross-track drift in the hold, and
      // differential thrust cancels its moment.
      const limit = airshipModel.maximumPropellerThrustN
      const lever = 2 * airshipModel.propellerArmM[1] * Math.cos(measured), sway = -vn * s0 + ve * c0, crossTrack = -dn * s0 + de * c0
      const swayN = lever < k.minimumYawLeverM ? 0 : holdYaw === null ? -heaveMass * k.velocityGain * airSway : heaveMass * k.velocityGain * (clamp(0.35 * crossTrack, 0.5) - sway)
      let stern = clamp(lever >= k.minimumYawLeverM ? swayN : -torque / airshipModel.sternArmM, airshipModel.maximumSternThrustN)
      const residual = torque + airshipModel.sternArmM * stern
      const differential = lever >= k.minimumYawLeverM ? residual / lever : 0
      const leftProp = clamp(totalN / 2 + differential, limit), rightProp = clamp(totalN / 2 - differential, limit)
      if (lever >= k.minimumYawLeverM) {
        // Only borrow the stern thruster for yaw when propeller saturation leaves unachieved torque.
        const unachievedTorque = residual - ((leftProp - rightProp) / 2) * lever
        if (Math.abs(unachievedTorque) > 1e-9) stern = clamp(stern - unachievedTorque / airshipModel.sternArmM, airshipModel.maximumSternThrustN)
      }
      const actuators = [leftProp, rightProp, vectorCommand, stern]
      return result(c, actuators, c.mission.state === 'paused' ? 'airship-paused-hold' : 'airship-vectored-track', false)
    }
    catch (error) { latched = error instanceof Error ? error.message : 'airship-control-fault'; return result(c, neutral, latched, true) }
  } }
}
