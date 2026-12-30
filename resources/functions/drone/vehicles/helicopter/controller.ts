import type { SensorVector } from '../../sensors/types'
import type { VehicleController, VehicleControllerContext, VehicleControlOutput } from '../types'
import { rotateNedToBody } from '../../controls/physics'
import { vehicleReference } from '../measurements'
import { createVehicleReplayGuard } from '../replay'
import { bladeElementRotor, collectiveForThrust, empiricalInducedRatio, empiricalInflowMaximumAdvance, helicopterModel } from './plant'
import type { RotorInflowModel } from './plant'
import { qualifyHelicopterMeasurement } from './sensors'
import type { SwashplateProfile } from './swashplate'
import { createVehicleControllerClock } from '../clock'
import { wrapAngleRad } from '../../internal/math'
import { createSwashplateServos } from './swashplate'

const clamp = (n: number, low: number, high = -low) => Math.max(Math.min(low, high), Math.min(Math.max(low, high), n))
const wrap = wrapAngleRad

/** Declared gains and limits for the owned single-rotor controller. */
export const helicopterControl = Object.freeze({
  spoolRadS2: 40,
  liftoffFraction: 0.97,
  rotorSpeedBand: Object.freeze([0.85, 1.15] as const),
  governorGain: 0.03,
  governorIntegral: 0.1,
  positionGain: 0.8,
  speedLimitMps: 3,
  climbMps: 1.5,
  descentMps: 1,
  touchdownMps: 0.4,
  velocityGain: 1.6,
  velocityIntegral: 0.4,
  verticalGain: 2.5,
  verticalIntegral: 1.2,
  integralLimitMps2: 2,
  accelerationLimitMps2: 3,
  tiltLimitRad: 0.35,
  attitudeGain: 5,
  yawGain: 2,
  yawRateLimitRadS: 1,
  rateGain: 12,
  yawRateGain: 6,
  flatPitchRad: -0.02,
})

/**
 * Declared autorotation response. Power loss is detected from ESC telemetry: measured motor torque near
 * zero while throttle is commanded. Collective then governs rotor speed against the descent; near the
 * ground a flare trades rotor energy for thrust to slow the touchdown.
 */
export const helicopterAutorotation = Object.freeze({
  detectThrottle: 0.2,
  detectTorqueNm: 0.05,
  detectMs: 100,
  collectiveGain: 0.004,
  collectiveIntegral: 0.006,
  minimumRotorFraction: 0.6,
  flareDecelerationMps2: 7,
  flareMarginM: 1,
  touchdownMps: 0.5,
  flareVerticalGain: 3,
})

/** Blade pitch that produces a thrust on the empirical inflow model; algebraic inversion with bisection fallback. */
export function collectiveForThrustInDescent(thrustN: number, speedRadS: number, axialMps: number, inPlaneMps: number, inflow: RotorInflowModel = 'empirical-descent-v1') {
  if (![thrustN, speedRadS, axialMps, inPlaneMps].every(Number.isFinite) || speedRadS <= 0) {
    throw new RangeError('Invalid descent collective parameters')
  }
  const m = helicopterModel
  const loInit: number = m.collectiveRad[0], hiInit: number = m.collectiveRad[1]
  const tip = speedRadS * m.rotorRadiusM
  if (Number.isFinite(thrustN) && Number.isFinite(tip) && tip >= 1 && Number.isFinite(axialMps) && Number.isFinite(inPlaneMps)) {
    const area = Math.PI * m.rotorRadiusM * m.rotorRadiusM
    const dynamic = m.airDensityKgM3 * area * tip * tip
    const ct = thrustN / dynamic
    const mu = Math.min(0.5, Math.abs(inPlaneMps) / tip)
    const k = m.rotorSolidity * m.liftSlopePerRad / 2
    if (inflow === 'empirical-descent-v1' && mu < empiricalInflowMaximumAdvance) {
      const climb = axialMps / tip
      const hover = Math.sqrt(Math.abs(ct) / 2)
      const lambda = hover < 1e-9 ? climb : climb + Math.sign(ct) * hover * empiricalInducedRatio(Math.sign(ct) * climb / hover)
      const direct = (ct / k + lambda / 2) / (1 / 3 + mu * mu / 2)
      if (Number.isFinite(direct)) {
        if (direct <= loInit && bladeElementRotor(loInit, speedRadS, m.rotorRadiusM, m.rotorSolidity, axialMps, inPlaneMps, inflow).thrustN >= thrustN) return loInit
        if (direct >= hiInit && bladeElementRotor(hiInit, speedRadS, m.rotorRadiusM, m.rotorSolidity, axialMps, inPlaneMps, inflow).thrustN <= thrustN) return hiInit
        if (direct > loInit && direct < hiInit) {
          const check = bladeElementRotor(direct, speedRadS, m.rotorRadiusM, m.rotorSolidity, axialMps, inPlaneMps, inflow).thrustN
          if (Math.abs(check - thrustN) <= 1e-4 * Math.max(1, Math.abs(thrustN))) return direct
        }
      }
    }
    else {
      return clamp(collectiveForThrust(thrustN, speedRadS, axialMps, inPlaneMps), loInit, hiInit)
    }
  }
  let lo: number = loInit, hi: number = hiInit
  const thrust = (pitch: number) => bladeElementRotor(pitch, speedRadS, m.rotorRadiusM, m.rotorSolidity, axialMps, inPlaneMps, inflow).thrustN
  if (thrust(lo) >= thrustN) return lo
  if (thrust(hi) <= thrustN) return hi
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2
    if (thrust(mid) < thrustN) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/**
 * `powerLossResponse` omitted keeps the retained controller, which latches a rotor speed fault on power loss.
 * `swashplate` routes collective and cyclic through that head's servo allocation; omitted, they pass straight through.
 */
export function createHelicopterController(options: { powerLossResponse?: 'autorotation-v1', swashplate?: SwashplateProfile } = {}): VehicleController {
  const m = helicopterModel, k = helicopterControl, auto = helicopterAutorotation
  if (options.powerLossResponse !== undefined && options.powerLossResponse !== 'autorotation-v1') throw new RangeError('Invalid helicopter power loss response')
  const autorotationEnabled = options.powerLossResponse === 'autorotation-v1'
  const servos = options.swashplate ? createSwashplateServos(options.swashplate) : null
  let autorotating = false, flaring = false, lowTorqueSinceMs: number | null = null, autoCollective: number = k.flatPitchRad
  const replay = createVehicleReplayGuard('helicopter-sensor-replay')
  let latched = ''
  const clock = createVehicleControllerClock(60)
  let spoolTarget = 0, governor = 0, throttle = 0, airborne = false, heading: number | null = null
  const approach = { key: '', downM: 0 }
  const integral: [number, number, number] = [0, 0, 0]
  function result(c: VehicleControllerContext, actuators: number[], reason: string, inhibited: boolean): VehicleControlOutput {
    if (servos && inhibited) servos.reset()
    if (servos && !inhibited) {
      // The servos produce the achieved blade pitch, which the plant receives inside its own ranges.
      const achieved = servos.step([actuators[0]!, actuators[1]!, actuators[2]!], c.nowMs).achieved
      actuators = [clamp(achieved[0], m.collectiveRad[0], m.collectiveRad[1]), clamp(achieved[1], m.cyclicRad), clamp(achieved[2], m.cyclicRad), actuators[3]!, actuators[4]!]
    }
    return { kind: 'simulated-vehicle-control', vehicle: 'helicopter', atMs: c.nowMs, actuators: [...actuators], inhibited, reason, physicalFlightEnabled: false, boardOutputsInhibited: true }
  }
  /** Unpowered descent: collective governs rotor speed, cyclic stops horizontal motion, then a flare. */
  function autorotate(c: VehicleControllerContext, s: { omega: number, grounded: boolean, pd: number, vn: number, ve: number, vd: number, roll: number, pitch: number, yaw: number, q: [number, number, number, number], wx: number, wy: number, wz: number, dt: number }): VehicleControlOutput {
    if (s.grounded) throw new Error('helicopter-autorotation-landed')
    if (s.omega < auto.minimumRotorFraction * m.nominalRotorSpeedRadS) throw new Error('helicopter-rotor-speed')
    throttle = 0
    const height = -s.pd
    const bodyVel = rotateNedToBody(s.q, [s.vn, s.ve, s.vd])
    const bodyClimb = -bodyVel[2], inPlane = Math.hypot(bodyVel[0], bodyVel[1])
    if (!flaring && s.vd > 1 && height <= s.vd * s.vd / (2 * auto.flareDecelerationMps2) + auto.flareMarginM) flaring = true
    // The skids can touch and lift off between two contact samples, which the position estimate does not see.
    // Once it reaches the surface the flare is over: holding pitch would climb away on a decaying rotor.
    if (flaring && height <= 0) throw new Error('helicopter-autorotation-landed')
    let collective: number
    if (flaring) {
      // Follow a constant-deceleration descent profile down to the touchdown speed, so rotor energy is spent across the flare.
      const profileMps = Math.sqrt(auto.touchdownMps ** 2 + 2 * auto.flareDecelerationMps2 * Math.max(0, height))
      const thrustN = m.massKg * (m.gravityMps2 + auto.flareDecelerationMps2 + auto.flareVerticalGain * (s.vd - profileMps)) / Math.max(0.5, Math.cos(s.roll) * Math.cos(s.pitch))
      collective = clamp(collectiveForThrustInDescent(Math.max(0, thrustN), Math.max(s.omega, 1), bodyClimb, inPlane), m.collectiveRad[0], m.collectiveRad[1])
    }
    else {
      const error = s.omega - m.nominalRotorSpeedRadS
      autoCollective = clamp(autoCollective + auto.collectiveIntegral * error * s.dt, m.collectiveRad[0], m.collectiveRad[1])
      collective = clamp(autoCollective + auto.collectiveGain * error, m.collectiveRad[0], m.collectiveRad[1])
    }
    // Horizontal velocity to zero with the retained cyclic chain; the rotor carries about the weight.
    const accel = [s.vn, s.ve].map(v => clamp(-k.velocityGain * v, k.accelerationLimitMps2))
    const f: SensorVector = [m.massKg * accel[0]!, m.massKg * accel[1]!, -m.massKg * m.gravityMps2]
    const c0 = Math.cos(s.yaw), s0 = Math.sin(s.yaw)
    const pitchTarget = clamp(Math.atan2(-(c0 * f[0] + s0 * f[1]), -f[2]), k.tiltLimitRad)
    const rollTarget = clamp(Math.atan2((-s0 * f[0] + c0 * f[1]) * Math.cos(pitchTarget), -f[2]), k.tiltLimitRad)
    heading ??= s.yaw
    const rateCommand: SensorVector = [k.attitudeGain * (rollTarget - s.roll), k.attitudeGain * (pitchTarget - s.pitch), clamp(k.yawGain * wrap(heading - s.yaw), k.yawRateLimitRadS)]
    const alpha: SensorVector = [k.rateGain * (rateCommand[0] - s.wx), k.rateGain * (rateCommand[1] - s.wy), k.yawRateGain * (rateCommand[2] - s.wz)]
    const thrustEstimate = m.massKg * m.gravityMps2, stiffness = Math.max(5, thrustEstimate * m.mastHeightM + m.hubStiffnessNmRad), inertia = m.inertiaKgM2
    const cyclicForward = clamp(-(inertia[1] * alpha[1]) / stiffness, m.cyclicRad), cyclicRight = clamp(inertia[0] * alpha[0] / stiffness, m.cyclicRad)
    // No motor reaction to cancel: the tail only answers the yaw acceleration demand.
    const tailSpeed = Math.max(s.omega, 1) * m.tailGearRatio, bodySway = bodyVel[1], tailInPlane = Math.hypot(bodyVel[0], bodyVel[2])
    const tailPitch = clamp(collectiveForThrust(-inertia[2] * alpha[2] / m.tailArmM, tailSpeed, bodySway - s.wz * m.tailArmM, tailInPlane, m.tailRadiusM, m.tailSolidity), m.tailPitchRad)
    return result(c, [collective, cyclicForward, cyclicRight, tailPitch, 0], flaring ? 'helicopter-autorotation-flare' : 'helicopter-autorotation', false)
  }
  return { step(c) {
    const neutral = [0, 0, 0, 0, 0]
    const tick = clock.step(c.nowMs, c.enabled)
    if (!tick.ok) latched ||= 'helicopter-control-clock-gap'
    const dt = tick.dtS
    if (!c.enabled) {
      spoolTarget = 0; governor = 0; throttle = 0; integral[0] = 0; integral[1] = 0; integral[2] = 0
      lowTorqueSinceMs = null; autorotating = false; flaring = false; autoCollective = k.flatPitchRad
      airborne = false; heading = null; approach.key = ''; approach.downM = 0
      return result(c, neutral, latched || 'helicopter-authority-inhibited', true)
    }
    if (latched) return result(c, neutral, latched, true)
    if (!c.mission.targetM || !['running', 'paused'].includes(c.mission.state)) return result(c, neutral, 'helicopter-no-active-target', true)
    try {
      const e = c.estimate, p = e.localPosition, a = e.attitude, rate = c.controlRate
      if (c.mission.vehicle !== 'helicopter' || e.physicalFlightEnabled !== false || !e.health.tilt || !e.health.localPosition || !p || !a || e.evidence !== 'fixture') throw new Error('helicopter-estimate-unavailable')
      const fresh = (at: number | null | undefined, max: number) => at !== null && at !== undefined && Number.isFinite(at) && at <= c.nowMs && c.nowMs - at <= max
      if (e.nowMs !== c.nowMs || !fresh(a.capturedAtMs, 60) || !fresh(p.capturedAtMs, 200) || !fresh(p.predictedToMs, 40)
        || !Array.isArray(p.positionM) || p.positionM.length !== 3
        || !Array.isArray(p.velocityMps) || p.velocityMps.length !== 3
        || !Array.isArray(a.eulerRad) || a.eulerRad.length !== 3
        || !Array.isArray(a.quaternionWxyz) || a.quaternionWxyz.length !== 4
        || [...p.positionM, ...p.velocityMps, ...a.eulerRad, ...a.quaternionWxyz].some(v => !Number.isFinite(v))
        || Math.abs(Math.hypot(...a.quaternionWxyz) - 1) > 1e-6) throw new Error('helicopter-estimate-epoch')
      const estimateReference = vehicleReference(e)
      if (!rate || rate.evidence !== 'modeled-qualified-imu' || rate.reference !== estimateReference || !fresh(rate.capturedAtMs, 40) || !Array.isArray(rate.angularRateRadS) || rate.angularRateRadS.length !== 3 || !rate.angularRateRadS.every(Number.isFinite)) throw new Error('helicopter-rate-unavailable')
      if (!Array.isArray(c.mission.targetM) || c.mission.targetM.length !== 3 || !c.mission.targetM.every(Number.isFinite)) throw new Error('helicopter-target-invalid')
      const measurement = qualifyHelicopterMeasurement(c.measurement, c.nowMs, estimateReference)
      if (replay.reference !== null && replay.reference !== estimateReference) throw new Error('helicopter-estimate-reference-changed')
      replay.check(measurement)
      const omega = Number(measurement.values.rotorSpeedRadS), grounded = measurement.values.onSurface === true
      const [pn, pe, pd] = p.positionM as SensorVector, [vn, ve, vd] = p.velocityMps as SensorVector, [roll, pitch, yaw] = a.eulerRad
      const [wx, wy, wz] = rate.angularRateRadS
      // Rotor speed: ramp the governed target, then hold it. Outside the band once flying, the rotor cannot
      // be trusted to carry the aircraft and the fault latches.
      spoolTarget = Math.min(m.nominalRotorSpeedRadS, spoolTarget + k.spoolRadS2 * dt)
      const spooled = omega >= k.liftoffFraction * m.nominalRotorSpeedRadS
      if (!grounded && spooled) airborne = true
      if (autorotationEnabled && airborne && !autorotating) {
        const lowTorque = throttle > auto.detectThrottle && Number(measurement.values.motorTorqueNm) < auto.detectTorqueNm
        lowTorqueSinceMs = lowTorque ? lowTorqueSinceMs ?? c.nowMs : null
        if (lowTorqueSinceMs !== null && c.nowMs - lowTorqueSinceMs >= auto.detectMs) { autorotating = true; autoCollective = k.flatPitchRad }
      }
      if (autorotating) return autorotate(c, { omega, grounded, pd, vn, ve, vd, roll, pitch, yaw, q: a.quaternionWxyz, wx, wy, wz, dt })
      if (airborne && !grounded && (omega < k.rotorSpeedBand[0] * m.nominalRotorSpeedRadS || omega > k.rotorSpeedBand[1] * m.nominalRotorSpeedRadS)) throw new Error('helicopter-rotor-speed')
      const target = c.mission.targetM
      heading ??= yaw
      // Position to velocity, descending only over the target so landings end on the pad.
      const dn = target[0] - pn, de = target[1] - pe, horizontal = Math.hypot(dn, de)
      const speed = Math.min(k.speedLimitMps, k.positionGain * horizontal), scale = horizontal > 1e-6 ? speed / horizontal : 0
      // The approach height is captured once per target, so vertical drift during the approach is pulled back.
      const targetKey = target.join(',')
      if (targetKey !== approach.key) { approach.key = targetKey; approach.downM = pd }
      const landing = target[2] >= 0, downM = target[2] > approach.downM && horizontal > 1.5 ? approach.downM : target[2]
      const vdCommand = clamp(k.positionGain * (downM - pd), -k.climbMps, k.descentMps)
      const command: SensorVector = [dn * scale, de * scale, landing && downM === target[2] ? Math.max(vdCommand, k.touchdownMps) : vdCommand]
      const velocity: SensorVector = [vn, ve, vd]
      const liftOff = spooled && spoolTarget >= m.nominalRotorSpeedRadS
      const holding = grounded && (!liftOff || (landing && downM === target[2]))
      // The vertical loop is stiffer: collective inversion cannot see the wind, so translational lift is misjudged.
      const accel = [0, 1, 2].map(i => {
        const error = command[i]! - velocity[i]!, vertical = i === 2
        if (!holding) integral[i] = clamp(integral[i]! + (vertical ? k.verticalIntegral : k.velocityIntegral) * error * dt, k.integralLimitMps2)
        return clamp((vertical ? k.verticalGain : k.velocityGain) * error + integral[i]!, k.accelerationLimitMps2)
      }) as SensorVector
      // Thrust vector, then the attitude that points the rotor along it with the held heading.
      const f: SensorVector = [m.massKg * accel[0], m.massKg * accel[1], m.massKg * (accel[2] - m.gravityMps2)]
      const c0 = Math.cos(yaw), s0 = Math.sin(yaw)
      const pitchTarget = clamp(Math.atan2(-(c0 * f[0] + s0 * f[1]), -f[2]), k.tiltLimitRad)
      const rollTarget = clamp(Math.atan2((-s0 * f[0] + c0 * f[1]) * Math.cos(pitchTarget), -f[2]), k.tiltLimitRad)
      const thrustN = holding ? 0 : Math.max(0, -f[2]) / Math.max(0.5, Math.cos(roll) * Math.cos(pitch))
      const bodyVel = rotateNedToBody(a.quaternionWxyz, velocity)
      const bodyClimb = -bodyVel[2], inPlane = Math.hypot(bodyVel[0], bodyVel[1])
      const tailInPlane = Math.hypot(bodyVel[0], bodyVel[2])
      const collective = holding ? k.flatPitchRad : clamp(collectiveForThrust(thrustN, Math.max(omega, 1), bodyClimb, inPlane), m.collectiveRad[0], m.collectiveRad[1])
      // Attitude to body rates to angular acceleration, then the disk tilt whose hub moment supplies it.
      const yawError = wrap(heading - yaw)
      const rateCommand: SensorVector = [k.attitudeGain * (rollTarget - roll), k.attitudeGain * (pitchTarget - pitch), clamp(k.yawGain * yawError, k.yawRateLimitRadS)]
      const alpha: SensorVector = [k.rateGain * (rateCommand[0] - wx), k.rateGain * (rateCommand[1] - wy), k.yawRateGain * (rateCommand[2] - wz)]
      const stiffness = Math.max(5, (holding ? 0 : thrustN) * m.mastHeightM + m.hubStiffnessNmRad)
      const inertia = m.inertiaKgM2
      const cyclicForward = holding ? 0 : clamp(-(inertia[1] * alpha[1]) / stiffness, m.cyclicRad)
      const cyclicRight = holding ? 0 : clamp(inertia[0] * alpha[0] / stiffness, m.cyclicRad)
      // Governor first: compute current-tick throttle from main-rotor and estimated tail torque load
      // so tail anti-torque feedforward avoids 1-tick lag on collective steps.
      const maxMotorTorqueNm = Math.min(m.maximumMotorTorqueNm, m.maximumMotorPowerW / Math.max(omega, 1))
      const tailSpeed = Math.max(omega, 1) * m.tailGearRatio
      const bodySway = bodyVel[1]
      const mainLoad = bladeElementRotor(collective, Math.max(omega, 1), m.rotorRadiusM, m.rotorSolidity, bodyClimb, inPlane).torqueNm
      const estTailThrust = (throttle * maxMotorTorqueNm - inertia[2] * alpha[2]) / m.tailArmM
      const estTailPitch = clamp(collectiveForThrust(estTailThrust, tailSpeed, bodySway - wz * m.tailArmM, tailInPlane, m.tailRadiusM, m.tailSolidity), m.tailPitchRad)
      const load = mainLoad + bladeElementRotor(estTailPitch, tailSpeed, m.tailRadiusM, m.tailSolidity, bodySway - wz * m.tailArmM, tailInPlane).torqueNm * m.tailGearRatio
      const speedError = spoolTarget - omega
      const unclampedThrottle = load / maxMotorTorqueNm + k.governorGain * speedError + governor
      if ((unclampedThrottle < 1 || speedError < 0) && (unclampedThrottle > 0 || speedError > 0)) {
        governor = clamp(governor + k.governorIntegral * speedError * dt, 0.3)
      }
      throttle = clamp(load / maxMotorTorqueNm + k.governorGain * speedError + governor, 0, 1)
      // Tail: cancel current-tick motor reaction torque, plus the yaw acceleration demand.
      const motorTorque = throttle * maxMotorTorqueNm
      const tailThrust = (motorTorque - inertia[2] * alpha[2]) / m.tailArmM
      const tailPitch = clamp(collectiveForThrust(tailThrust, tailSpeed, bodySway - wz * m.tailArmM, tailInPlane, m.tailRadiusM, m.tailSolidity), m.tailPitchRad)
      const reason = holding ? (airborne ? 'helicopter-landed-flat-pitch' : 'helicopter-rotor-spool') : c.mission.state === 'paused' ? 'helicopter-paused-hold' : 'helicopter-cyclic-track'
      return result(c, [collective, cyclicForward, cyclicRight, tailPitch, throttle], reason, false)
    }
    catch (error) { latched = error instanceof Error ? error.message : 'helicopter-control-fault'; throttle = 0; return result(c, neutral, latched, true) }
  } }
}
