import type { VehicleController, VehicleControllerContext, VehicleControlOutput, VehicleMeasurement } from '../types'
import { airModel } from './plant'
import { createVehicleControllerClock } from '../clock'
import { vehicleReference } from '../measurements'
import { createTecs } from './tecs'
import type { AirSoaringConfig } from './soaring'
import { wrapAngleRad } from '../../internal/math'
import { airSinkPolarMps, createThermalCentring } from './soaring'
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))
const wrap = wrapAngleRad
const vector = (v: unknown): v is number[] => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
/**
 * `bounded-energy-v1` is the recorded proportional energy feedback. `tecs-v1` is the declared total
 * energy controller in `tecs.ts`; it changes only airborne throttle and pitch targets.
 */
export const airEnergyControls = ['bounded-energy-v1', 'tecs-v1'] as const
export type AirEnergyControl = typeof airEnergyControls[number]
/**
 * `soaring` is opt-in: while the mission is paused in the air, the aircraft looks for lift on its
 * loiter and circles in it with the throttle closed. See `soaring.ts`.
 */
export function createAirController(options: { energyControl?: AirEnergyControl, soaring?: AirSoaringConfig } = {}): VehicleController {
  const energyControl = options.energyControl ?? 'bounded-energy-v1'
  if (!(airEnergyControls as readonly string[]).includes(energyControl)) throw new TypeError('Unknown fixed-wing energy control')
  const tecs = energyControl === 'tecs-v1' ? createTecs() : null
  const soaring = options.soaring ? { ...options.soaring } : null, centring = soaring ? createThermalCentring(soaring) : null
  let lastThrottle = 0, lastSpeed: number | null = null, speedRate = 0, lift = 0, pausedAtMs: number | null = null
  let lastThermal: { centreM: [number, number] } | null = null, lastTecsOutput: { throttle: number, pitchRad: number } | null = null
  const clock = createVehicleControllerClock(60)
  let lastSequence = -1, lastCaptured = -Infinity, lastMeasurement: VehicleMeasurement | null = null, signature: string | null = null, reference: string | null = null, fault = ''
  let hasFlown = false, lastTask = '', landingContact = false
  let loiterCenter: number[] | null = null, landingHeading: number | null = null, approach: 'established' | { holdDownM: number, outbound: boolean } | null = null
  function output(c: VehicleControllerContext, a: number[], reason: string, inhibited = false): VehicleControlOutput { return { kind: 'simulated-vehicle-control', vehicle: 'fixed-wing', atMs: c.nowMs, actuators: [...a], inhibited, reason, physicalFlightEnabled: false, boardOutputsInhibited: true } }
  function qualify(c: VehicleControllerContext, m: VehicleMeasurement | null) {
    if (!m || m.version !== 1 || m.evidence !== 'modeled-vehicle-sensors' || m.vehicle !== 'fixed-wing' || !Number.isSafeInteger(m.sequence) || m.sequence < 1 || !Number.isFinite(m.capturedAtMs) || !Number.isFinite(m.receivedAtMs) || m.capturedAtMs > m.receivedAtMs || m.receivedAtMs > c.nowMs || c.nowMs - m.capturedAtMs > 160 || m.receivedAtMs - m.capturedAtMs !== 60) return false
    const expectedReference = vehicleReference(c.estimate)
    if (m.reference !== expectedReference || (reference !== null && m.reference !== reference)) return false
    const v = m.values
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false
    if (typeof v.differentialPressurePa !== 'number' || !Number.isFinite(v.differentialPressurePa) || v.differentialPressurePa < 0 || Math.abs(Math.sqrt(2 * v.differentialPressurePa / airModel.densityKgM3) - (v.airspeedMps as number)) > 0.02 || typeof v.airspeedMps !== 'number' || !Number.isFinite(v.airspeedMps) || v.airspeedMps < 0 || v.airspeedMps > 60 || typeof v.alphaRad !== 'number' || !Number.isFinite(v.alphaRad) || Math.abs(v.alphaRad) > Math.PI || typeof v.betaRad !== 'number' || !Number.isFinite(v.betaRad) || Math.abs(v.betaRad) > Math.PI || typeof v.onSurface !== 'boolean' || typeof v.stopped !== 'boolean' || !Array.isArray(v.rateRadS) || v.rateRadS.length !== 3 || !v.rateRadS.every(n => Number.isFinite(n) && Math.abs(n) < 40)) return false
    if (m.sequence < lastSequence || m.capturedAtMs < lastCaptured || (m.sequence > lastSequence && m.capturedAtMs <= lastCaptured)) return false
    if (m.sequence === lastSequence) {
      signature ??= JSON.stringify(lastMeasurement)
      if (JSON.stringify(m) !== signature) return false
    }
    else {
      lastSequence = m.sequence; lastCaptured = m.capturedAtMs; lastMeasurement = structuredClone(m); signature = null; reference = m.reference
    }
    return true
  }
  return {
    step(c) {
      const tick = clock.step(c.nowMs, c.enabled)
      if (!tick.ok) fault ||= 'air-control-clock-gap'
      if (!c.enabled) {
        tecs?.reset()
        centring?.reset()
        pausedAtMs = null
        lastSpeed = null
        speedRate = 0
        lift = 0
        lastThrottle = 0
        lastThermal = null
        lastTecsOutput = null
        loiterCenter = null
        landingHeading = null
        approach = null
        landingContact = false
        lastTask = ''
        return output(c, [0, 0, 0, 0, 1], fault || 'authority-disabled', true)
      }
      if (fault) return output(c, [0, 0, 0, 0, 1], fault, true)
      if (!qualify(c, c.measurement)) fault = 'air-sensor-unqualified'
      if (!c.estimate.health.tilt || !c.estimate.health.localPosition || !c.estimate.attitude || !c.estimate.localPosition || c.nowMs !== c.estimate.nowMs || c.estimate.localPosition.predictedToMs !== c.nowMs || !vector(c.estimate.attitude.eulerRad) || !vector(c.estimate.localPosition.positionM) || !vector(c.estimate.localPosition.velocityMps)) fault ||= 'air-estimator-unhealthy'
      if (fault) return output(c, [0, 0, 0, 0, 1], fault, true)
      const values = c.measurement!.values, speed = values.airspeedMps as number, alpha = values.alphaRad as number, contact = values.onSurface as boolean, rates = values.rateRadS as number[]
      const position = c.estimate.localPosition!.positionM, velocity = c.estimate.localPosition!.velocityMps, [roll, pitch, yaw] = c.estimate.attitude!.eulerRad
      if (!contact) hasFlown = true
      if (speed > airModel.maximumMps || (!contact && hasFlown && (speed < airModel.minimumMps || Math.abs(alpha) > airModel.stallAlphaRad + 0.03)) || Math.abs(roll!) > 0.9 || Math.abs(pitch!) > 0.65) fault = 'air-flight-envelope'
      if (fault) return output(c, [0, 0, 0, 0, 1], fault, true)
      const paused = c.mission.state === 'paused'
      const landing = !paused && (c.mission.taskKind === 'land' || c.mission.taskKind === 'stop')
      if (c.mission.taskId !== lastTask) { landingContact = false; landingHeading = null; approach = null; lastTask = c.mission.taskId }
      if (paused) approach = null
      if (paused && contact) return output(c, [0, 0, 0, 0, 1], 'runway-paused')
      if (landing && contact && hasFlown) landingContact = true
      if (landing && landingContact) return output(c, [0, clamp(-roll! * 1.4 - rates[0]! * 0.25, -0.4, 0.4), clamp(-pitch! * 1.4 - rates[1]! * 0.25, -0.4, 0.4), 0, 1], 'landing-rollout')
      if (paused && !loiterCenter) loiterCenter = [position[0]! - 45 * Math.sin(yaw!), position[1]! + 45 * Math.cos(yaw!), position[2]!]
      if (!paused) loiterCenter = null
      const goal = paused ? loiterCenter : c.mission.targetM
      if (!goal || !vector(goal)) return output(c, [0, 0, 0, 0, 1], 'air-mission-target-missing', true)
      const dx = goal[0]! - position[0]!, dy = goal[1]! - position[1]!, distance = Math.hypot(dx, dy)
      let desiredHeading = Math.atan2(dy, dx), approachRemaining = distance
      let reentryDownM: number | null = null
      if (landing) {
        landingHeading ??= desiredHeading
        const along = dx * Math.cos(landingHeading) + dy * Math.sin(landingHeading)
        approachRemaining = Math.max(0, along)
        const crossTrack = -dx * Math.sin(landingHeading) + dy * Math.cos(landingHeading)
        // Approach re-entry. A landing resumed from a loiter can be far off final. Until the aircraft is
        // on final (within 15 m of the centreline, tracking along it, more than 70 m out), it holds its
        // height, flies out to a point 250 m before the touchdown goal and turns back to intercept.
        const course = Math.hypot(velocity[0]!, velocity[1]!) > 3 ? Math.atan2(velocity[1]!, velocity[0]!) : yaw!
        const onFinal = Math.abs(crossTrack) < 15 && Math.abs(wrap(course - landingHeading)) < 0.5 && along > 40
        if (approach === null) approach = onFinal ? 'established' : { holdDownM: Math.min(position[2]!, -8), outbound: along < 160 }
        if (approach !== 'established') {
          if (onFinal && along > 70) approach = 'established'
          else {
            reentryDownM = approach.holdDownM
            // Outbound until 220 m out, then intercept final until it is established or the aircraft is
            // back within 70 m of the threshold, which sends it out again.
            if (approach.outbound && along > 220) approach.outbound = false
            else if (!approach.outbound && along < 70) approach.outbound = true
            if (!approach.outbound) desiredHeading = landingHeading + clamp(Math.atan2(crossTrack, 60), -0.6, 0.6)
            else {
              // Fly out past the entry, 60 m to the side the aircraft is already on, so there is room to
              // turn back onto final.
              const side = crossTrack > 0 ? -1 : 1
              const ex = goal[0]! - 250 * Math.cos(landingHeading) - side * 60 * Math.sin(landingHeading) - position[0]!
              const ey = goal[1]! - 250 * Math.sin(landingHeading) + side * 60 * Math.cos(landingHeading) - position[1]!
              desiredHeading = Math.atan2(ey, ex)
            }
          }
        }
        if (approach === 'established') desiredHeading = landingHeading + clamp(Math.atan2(crossTrack, Math.max(30, approachRemaining)), -0.3, 0.3)
      }
      if (paused || c.mission.taskKind === 'loiter') {
        const radial = Math.atan2(position[1]! - goal[1]!, position[0]! - goal[0]!)
        desiredHeading = radial + Math.PI / 2 + Math.atan2(distance - 45, 30)
      }
      const groundCourse = Math.hypot(velocity[0]!, velocity[1]!) > 3 ? Math.atan2(velocity[1]!, velocity[0]!) : yaw!
      let thermal: { centreM: [number, number] } | null = null
      if (soaring && centring) {
        if (!paused || contact) {
          pausedAtMs = null
          centring.reset()
        }
        else if (tick.dtS > 0) {
          // Air mass lift from total energy, less the propeller's work, plus the polar sink.
          const dtS = clamp(tick.dtS, 0.001, 0.06)
          if (lastSpeed !== null) speedRate += (dtS / (soaring.speedRateTauS + dtS)) * ((speed - lastSpeed) / dtS - speedRate)
          lastSpeed = speed
          const energyRate = -velocity[2]! + speed * speedRate / airModel.gravityMps2 - lastThrottle * airModel.maxThrustN * speed / (airModel.massKg * airModel.gravityMps2)
          lift += (dtS / (soaring.liftTauS + dtS)) * (energyRate + airSinkPolarMps(Math.max(airModel.minimumMps, speed), clamp(roll!, -0.6, 0.6)) - lift)
          pausedAtMs ??= c.nowMs
          const steady = c.nowMs - pausedAtMs >= soaring.settleS * 1000
          const state = centring.step({ atS: c.nowMs / 1000, positionM: [position[0]!, position[1]!], heightM: -position[2]!, floorHeightM: -(loiterCenter?.[2] ?? position[2]!) - soaring.floorDropM, steady, liftMps: lift })
          if (state.mode === 'climb' && state.centreM) thermal = { centreM: state.centreM }
        }
        else if (lastThermal) {
          thermal = lastThermal
        }
      }
      lastThermal = thermal
      if (thermal) {
        const tx = position[0]! - thermal.centreM[0], ty = position[1]! - thermal.centreM[1]
        desiredHeading = Math.atan2(ty, tx) + Math.PI / 2 + Math.atan2(Math.hypot(tx, ty) - soaring!.orbitRadiusM, 15)
      }
      const headingBank = wrap(desiredHeading - groundCourse) * 1.2
      // An orbit (a paused loiter, a loiter task or a thermal) banks atan(v^2 / (g r)) for its radius,
      // plus heading correction.
      const orbitRadiusM = thermal ? soaring!.orbitRadiusM : (paused || c.mission.taskKind === 'loiter') && !contact ? 45 : null
      const bankLimit = thermal ? soaring!.bankLimitRad : 0.5
      const bankTarget = contact ? 0 : clamp(orbitRadiusM !== null ? Math.atan(speed ** 2 / (airModel.gravityMps2 * orbitRadiusM)) + headingBank : headingBank, -bankLimit, bankLimit)
      const targetSpeed = thermal ? soaring!.speedMps : landing ? 10.5 : airModel.cruiseMps
      let desiredDown = goal[2]!
      if (landing) desiredDown = reentryDownM ?? 0.25 - Math.min(20, approachRemaining * 0.055)
      const climbTarget = clamp((position[2]! - desiredDown) * (landing ? 0.35 : 0.12) - (landing && reentryDownM === null ? targetSpeed * 0.055 : 0), -1.5, 1.8)
      const targetLiftCoefficient = airModel.massKg * airModel.gravityMps2 / Math.max(10, 0.5 * airModel.densityKgM3 * speed ** 2 * airModel.areaM2 * Math.cos(bankTarget))
      const trimAlpha = clamp((targetLiftCoefficient - 0.25) / 4.8, -0.04, 0.12)
      let pitchTarget = clamp(climbTarget / Math.max(8, speed) + trimAlpha, -0.14, 0.22)
      if (contact) pitchTarget = speed >= airModel.rotationMps ? 0.13 : 0
      let throttle: number
      if (thermal) {
        // Closed throttle; pitch flies the polar glide angle and holds the soaring airspeed.
        if (tecs) tecs.reset()
        lastTecsOutput = null
        throttle = 0
        pitchTarget = clamp(trimAlpha - airSinkPolarMps(Math.max(airModel.minimumMps, speed), bankTarget) / Math.max(8, speed) + (speed - targetSpeed) * 0.04, -0.14, 0.22)
      }
      else if (tecs && !contact && tick.dtS > 0) {
        const dtS = clamp(tick.dtS, 0.001, 0.06)
        const energy = tecs.step({ dtS, heightM: -position[2]!, climbRateMps: -velocity[2]!, airspeedMps: speed, climbDemandMps: climbTarget, airspeedDemandMps: targetSpeed, minimumAirspeedMps: airModel.minimumMps, gravityMps2: airModel.gravityMps2, trimPitchRad: trimAlpha })
        throttle = energy.throttle; pitchTarget = energy.pitchRad
        lastTecsOutput = { throttle, pitchRad: pitchTarget }
      }
      else if (tecs && !contact && lastTecsOutput) {
        throttle = lastTecsOutput.throttle
        pitchTarget = lastTecsOutput.pitchRad
      }
      else {
        if (tecs) { tecs.reset(); lastTecsOutput = null }
        // Energy allocation: throttle supplies total specific-energy deficit; pitch allocates potential energy while protecting airspeed.
        const energyError = airModel.gravityMps2 * (position[2]! - desiredDown) + (targetSpeed ** 2 - speed ** 2) / 2
        throttle = contact ? 1 : clamp(0.25 + energyError * 0.012, 0, 1)
        if (!contact) pitchTarget -= clamp((targetSpeed - speed) * 0.025, 0, 0.08)
      }
      lastThrottle = throttle
      const pressureArea = Math.max(1, 0.5 * airModel.densityKgM3 * speed ** 2 * airModel.areaM2)
      // A steady banked turn needs a constant nose-up body pitch rate, q = yaw rate * sin(roll) * cos(pitch).
      // Without it the attitude loop settles nose-low in every sustained turn and the aircraft spirals down.
      const turnPitchRate = contact ? 0 : airModel.gravityMps2 * Math.tan(roll!) / Math.max(airModel.minimumMps, speed) * Math.sin(roll!) * Math.cos(pitch!)
      const rollRateTarget = clamp((bankTarget - roll!) * 2, -0.5, 0.5), pitchRateTarget = clamp((pitchTarget - pitch!) * 2 + turnPitchRate, -0.35, 0.35)
      // Airborne, the aileron also cancels the aerodynamic roll damping of the target rate (0.3 p b / 2V
      // against 0.12 per radian of aileron). Without it the roll loop reached only about 0.05 rad/s.
      const rollDamping = !contact ? 0.3 * rollRateTarget * airModel.spanM / (2 * Math.max(1, speed)) / 0.12 : 0
      const aileron = clamp(airModel.inertiaKgM2[0] * (rollRateTarget - rates[0]!) * 4 / (pressureArea * airModel.spanM * 0.12) + rollDamping, -0.4, 0.4)
      // Likewise the elevator cancels the pitch damping of the target rate (2 q c / 2V against 0.8 per radian).
      const pitchDamping = !contact ? 2 * pitchRateTarget * airModel.chordM / (2 * Math.max(1, speed)) / 0.8 : 0
      const elevator = clamp(airModel.inertiaKgM2[1] * (pitchRateTarget - rates[1]!) * 4 / (pressureArea * airModel.chordM * 0.8) + 0.1875 * alpha + pitchDamping, -0.4, 0.4)
      // Airborne, the rudder coordinates turns: it supplies the yaw moment that the turn's own
      // yaw rate meets as aerodynamic damping (0.25 r b / 2V against 0.08 per radian of rudder), and
      // feeds sideslip back with the sign that removes it. The plain damper, kept for the ground roll,
      // let a turn settle with about 0.1 rad of sideslip, whose side force cost a quarter of the turn rate.
      const beta = values.betaRad as number
      let rudder = clamp(beta * 0.6 - rates[2]! * 0.08, -0.4, 0.4)
      if (!contact) {
        const turnYawRate = airModel.gravityMps2 * Math.tan(roll!) / Math.max(airModel.minimumMps, speed) * Math.cos(roll!) * Math.cos(pitch!)
        rudder = clamp(0.25 * turnYawRate * airModel.spanM / (2 * Math.max(1, speed)) / 0.08 + beta * 0.6 - (rates[2]! - turnYawRate) * 0.08, -0.4, 0.4)
      }
      return output(c, [throttle, aileron, elevator, rudder, 0], thermal ? 'thermal-soaring' : paused ? 'bounded-air-loiter' : landing ? 'energy-managed-approach' : contact ? 'runway-takeoff' : 'energy-managed-flight')
    },
  }
}
