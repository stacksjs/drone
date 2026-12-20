import type { SensorVector } from '../../sensors/types'
import type { VehicleController, VehicleControllerContext, VehicleControlOutput } from '../types'
import { vehicleReference } from '../measurements'
import { bladeElementRotor, collectiveForThrust, helicopterModel } from './plant'
import { qualifyHelicopterMeasurement } from './sensors'

const clamp = (n: number, low: number, high = -low) => Math.max(Math.min(low, high), Math.min(Math.max(low, high), n))
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))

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

export function createHelicopterController(): VehicleController {
  const m = helicopterModel, k = helicopterControl
  let reference: string | null = null, sequence = 0, signature = '', capture = -Infinity, now = -Infinity, latched = ''
  let spoolTarget = 0, governor = 0, throttle = 0, airborne = false, heading: number | null = null
  const approach = { key: '', downM: 0 }
  const integral: [number, number, number] = [0, 0, 0]
  function result(c: VehicleControllerContext, actuators: number[], reason: string, inhibited: boolean): VehicleControlOutput {
    return { kind: 'simulated-vehicle-control', vehicle: 'helicopter', atMs: c.nowMs, actuators: [...actuators], inhibited, reason, physicalFlightEnabled: false, boardOutputsInhibited: true }
  }
  return { step(c) {
    const neutral = [0, 0, 0, 0, 0]
    if (!Number.isFinite(c.nowMs) || c.nowMs < now || (now !== -Infinity && c.nowMs - now > 60)) latched ||= 'helicopter-control-clock-gap'
    const dt = now === -Infinity ? 0.02 : Math.max(0.001, (c.nowMs - now) / 1000)
    now = c.nowMs
    if (!c.enabled) return result(c, neutral, latched || 'helicopter-authority-inhibited', true)
    if (latched) return result(c, neutral, latched, true)
    if (!c.mission.targetM || !['running', 'paused'].includes(c.mission.state)) return result(c, neutral, 'helicopter-no-active-target', true)
    try {
      const e = c.estimate, p = e.localPosition, a = e.attitude, rate = c.controlRate
      if (c.mission.vehicle !== 'helicopter' || e.physicalFlightEnabled !== false || !e.health.tilt || !e.health.localPosition || !p || !a || e.evidence !== 'fixture') throw new Error('helicopter-estimate-unavailable')
      const fresh = (at: number | null | undefined, max: number) => at !== null && at !== undefined && Number.isFinite(at) && at <= c.nowMs && c.nowMs - at <= max
      if (e.nowMs !== c.nowMs || !fresh(a.capturedAtMs, 60) || !fresh(p.capturedAtMs, 200) || !fresh(p.predictedToMs, 40) || [...p.positionM, ...p.velocityMps, ...a.eulerRad].some(v => !Number.isFinite(v))) throw new Error('helicopter-estimate-epoch')
      const estimateReference = vehicleReference(e)
      if (!rate || rate.evidence !== 'modeled-qualified-imu' || rate.reference !== estimateReference || !fresh(rate.capturedAtMs, 40) || !rate.angularRateRadS.every(Number.isFinite)) throw new Error('helicopter-rate-unavailable')
      const measurement = qualifyHelicopterMeasurement(c.measurement, c.nowMs, estimateReference), encoded = JSON.stringify(measurement)
      if (reference !== null && reference !== estimateReference) throw new Error('helicopter-estimate-reference-changed')
      if (reference !== null && (measurement.sequence < sequence || (measurement.sequence === sequence && encoded !== signature) || (measurement.sequence > sequence && measurement.capturedAtMs <= capture))) throw new Error('helicopter-sensor-replay')
      reference = measurement.reference; sequence = measurement.sequence; signature = encoded; capture = measurement.capturedAtMs
      const omega = Number(measurement.values.rotorSpeedRadS), grounded = measurement.values.onSurface === true
      const [pn, pe, pd] = p.positionM as SensorVector, [vn, ve, vd] = p.velocityMps as SensorVector, [roll, pitch, yaw] = a.eulerRad
      const [wx, wy, wz] = rate.angularRateRadS
      // Rotor speed: ramp the governed target, then hold it. Outside the band once flying, the rotor cannot
      // be trusted to carry the aircraft and the fault latches.
      spoolTarget = Math.min(m.nominalRotorSpeedRadS, spoolTarget + k.spoolRadS2 * dt)
      const spooled = omega >= k.liftoffFraction * m.nominalRotorSpeedRadS
      if (!grounded && spooled) airborne = true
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
      const bodyClimb = -(vd * Math.cos(roll) * Math.cos(pitch)), inPlane = Math.hypot(vn, ve)
      const collective = holding ? k.flatPitchRad : clamp(collectiveForThrust(thrustN, Math.max(omega, 1), bodyClimb, inPlane), m.collectiveRad[0], m.collectiveRad[1])
      // Attitude to body rates to angular acceleration, then the disk tilt whose hub moment supplies it.
      const yawError = wrap(heading - yaw)
      const rateCommand: SensorVector = [k.attitudeGain * (rollTarget - roll), k.attitudeGain * (pitchTarget - pitch), clamp(k.yawGain * yawError, k.yawRateLimitRadS)]
      const alpha: SensorVector = [k.rateGain * (rateCommand[0] - wx), k.rateGain * (rateCommand[1] - wy), k.yawRateGain * (rateCommand[2] - wz)]
      const stiffness = Math.max(5, (holding ? 0 : thrustN) * m.mastHeightM + m.hubStiffnessNmRad)
      const inertia = m.inertiaKgM2
      const cyclicForward = holding ? 0 : clamp(-(inertia[1] * alpha[1]) / stiffness, m.cyclicRad)
      const cyclicRight = holding ? 0 : clamp(inertia[0] * alpha[0] / stiffness, m.cyclicRad)
      // Tail: cancel the motor reaction, plus the yaw acceleration demand.
      const motorTorque = throttle * m.maximumMotorTorqueNm
      const tailThrust = (motorTorque - inertia[2] * alpha[2]) / m.tailArmM
      const tailSpeed = Math.max(omega, 1) * m.tailGearRatio
      const bodySway = -s0 * vn + c0 * ve
      const tailPitch = clamp(collectiveForThrust(tailThrust, tailSpeed, bodySway - wz * m.tailArmM, 0, m.tailRadiusM, m.tailSolidity), m.tailPitchRad)
      // Governor: model torque feedforward at the commanded pitches, plus PI on measured rotor speed.
      const load = bladeElementRotor(collective, Math.max(omega, 1), m.rotorRadiusM, m.rotorSolidity, bodyClimb, inPlane).torqueNm
        + bladeElementRotor(tailPitch, tailSpeed, m.tailRadiusM, m.tailSolidity, 0, 0).torqueNm * m.tailGearRatio
      const speedError = spoolTarget - omega
      governor = clamp(governor + k.governorIntegral * speedError * dt, 0.3)
      throttle = clamp(load / m.maximumMotorTorqueNm + k.governorGain * speedError + governor, 0, 1)
      const reason = holding ? (airborne ? 'helicopter-landed-flat-pitch' : 'helicopter-rotor-spool') : c.mission.state === 'paused' ? 'helicopter-paused-hold' : 'helicopter-cyclic-track'
      return result(c, [collective, cyclicForward, cyclicRight, tailPitch, throttle], reason, false)
    }
    catch (error) { latched = error instanceof Error ? error.message : 'helicopter-control-fault'; throttle = 0; return result(c, neutral, latched, true) }
  } }
}
