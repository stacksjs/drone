import type { SensorVector } from '../../sensors/types'
import type { Quaternion } from '../../estimation/frames'
import type { VehicleEnvironment, VehiclePlant, VehiclePlantState } from '../types'
import { multiplyQuaternion, normalizeQuaternion } from '../../estimation/frames'
import { rotateBodyToNed, rotateNedToBody } from '../../controls/physics'

/**
 * Fictional 4.2 kg electric single-rotor helicopter with a flybarless head, experimentally unqualified.
 *
 * Both rotors use blade element momentum theory with uniform inflow, solved by bisection. The main
 * rotor turns counter-clockwise seen from above, so the motor's reaction yaws the fuselage nose right and the tail rotor pushes right at the tail to oppose it.
 * Rotor speed is a state: motor torque, limited by current and power, against main rotor drag and
 * geared tail rotor drag. The tip-path plane follows cyclic through first-order flapping with the
 * blade Lock number time constant, lags body rates gyroscopically and flaps back with advance ratio.
 * Hub moments come from thrust acting at the mast height plus hub spring stiffness.
 */
export const helicopterModel = Object.freeze({
  massKg: 4.2,
  inertiaKgM2: Object.freeze([0.08, 0.22, 0.2] as const),
  airDensityKgM3: 1.2,
  gravityMps2: 9.80665,
  rotorRadiusM: 0.7,
  rotorSolidity: 0.0527,
  liftSlopePerRad: 5.7,
  profileDragCoefficient: 0.011,
  lockNumber: 3,
  rotorInertiaKgM2: 0.05,
  nominalRotorSpeedRadS: 150,
  mastHeightM: 0.22,
  hubStiffnessNmRad: 25,
  tailRadiusM: 0.13,
  tailSolidity: 0.12,
  tailArmM: 0.86,
  tailGearRatio: 4.7,
  maximumMotorTorqueNm: 6,
  maximumMotorPowerW: 900,
  /** Fuselage drag area, Cd times area, along body x, y and z. */
  fuselageDragAreaM2: Object.freeze([0.03, 0.12, 0.15] as const),
  fuselageRateDampingNms: Object.freeze([0.02, 0.03, 0.05] as const),
  servoTimeConstantS: 0.025,
  collectiveRad: Object.freeze([-0.05, 0.22] as const),
  cyclicRad: 0.15,
  tailPitchRad: 0.35,
  avionicsW: 8,
})

export interface RotorState { thrustN: number, torqueNm: number, inflowRatio: number, advanceRatio: number }

/**
 * Axial inflow ratio with the empirical induced velocity: lambda = climb + lambda_h f(climb / lambda_h),
 * lambda_h = sqrt(|C_T| / 2). The residual is scanned for its first sign change from below, then
 * bisected, so the result is deterministic where the curve is not monotonic.
 */
function solveEmpiricalInflow(thrustCoefficient: (lambda: number) => number, climb: number) {
  const residual = (lambda: number) => {
    const ct = thrustCoefficient(lambda), hover = Math.sqrt(Math.abs(ct) / 2)
    if (hover < 1e-9) return lambda - climb
    return lambda - climb - Math.sign(ct) * hover * empiricalInducedRatio(Math.sign(ct) * climb / hover)
  }
  const low = climb - 0.5, high = climb + 0.5
  // In hover and climb with positive thrust, the empirical inflow curve reduces to monotonic momentum theory.
  if (climb >= 0 && thrustCoefficient(climb) >= 0) {
    let a = climb, b = high
    if (residual(a) <= 0 && residual(b) >= 0) {
      for (let k = 0; k < 40; k++) {
        const mid = (a + b) / 2
        if (residual(mid) > 0) b = mid
        else a = mid
      }
      return (a + b) / 2
    }
  }
  const steps = 200
  let lo = low, previous = residual(low)
  for (let i = 1; i <= steps; i++) {
    const at = low + (high - low) * i / steps, value = residual(at)
    if (previous <= 0 && value >= 0) {
      let a = lo, b = at
      for (let k = 0; k < 40; k++) {
        const mid = (a + b) / 2
        if (residual(mid) > 0) b = mid
        else a = mid
      }
      return (a + b) / 2
    }
    lo = at
    previous = value
  }
  return climb
}

/**
 * Inflow ratio balancing momentum theory, lambda = climb + C_T(lambda) / (2 sqrt(mu^2 + lambda^2)), by
 * bisection on a bracket around the climb ratio. A relaxed fixed point diverges when a rotor descends into
 * its own wake, which a yawing tail rotor does; the bracket keeps every step finite and deterministic.
 */
function solveInflow(thrustCoefficient: (lambda: number) => number, climb: number, mu: number) {
  const residual = (lambda: number) => lambda - climb - thrustCoefficient(lambda) / (2 * Math.max(0.01, Math.hypot(mu, lambda)))
  const up = thrustCoefficient(climb) >= 0
  let lo = up ? climb : climb - 0.5, hi = up ? climb + 0.5 : climb
  if (residual(lo) > 0 || residual(hi) < 0) return climb
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2
    if (residual(mid) > 0) hi = mid
    else lo = mid
  }
  return (lo + hi) / 2
}

/**
 * Induced inflow over hover inflow in axial flight, against climb over hover inflow `x`. Above zero it
 * is momentum theory. Below -2 it is the windmill brake state. Between them, where momentum theory has
 * no solution (vortex ring and turbulent wake, including autorotation), it is Leishman's empirical
 * quartic with its constant taken as 1 so the curve joins momentum theory at hover.
 */
export function empiricalInducedRatio(x: number) {
  if (!Number.isFinite(x)) throw new RangeError('Invalid axial climb ratio')
  if (x >= 0) return -x / 2 + Math.sqrt(x * x / 4 + 1)
  if (x <= -2) return -x / 2 - Math.sqrt(x * x / 4 - 1)
  return 1 - 1.125 * x - 1.372 * x * x - 1.718 * x ** 3 - 0.655 * x ** 4
}
export type RotorInflowModel = 'momentum' | 'empirical-descent-v1'
/** Below this advance ratio the empirical model treats the rotor as in axial flight. */
export const empiricalInflowMaximumAdvance = 0.05

/**
 * Uniform inflow BEM rotor with untwisted blades. `axialMps` is the rotor's velocity along its thrust
 * axis relative to the air, positive in climb, and `inPlaneMps` the edgewise airspeed.
 */
export function bladeElementRotor(pitchRad: number, speedRadS: number, radiusM: number, solidity: number, axialMps: number, inPlaneMps: number, inflow: RotorInflowModel = 'momentum'): RotorState {
  const m = helicopterModel
  if (![pitchRad, speedRadS, radiusM, solidity, axialMps, inPlaneMps].every(Number.isFinite) || speedRadS < 0 || radiusM <= 0 || solidity <= 0) throw new RangeError('Invalid rotor operating point')
  const tip = speedRadS * radiusM
  if (tip < 1) return { thrustN: 0, torqueNm: 0, inflowRatio: 0, advanceRatio: 0 }
  const mu = Math.min(0.5, Math.abs(inPlaneMps) / tip), k = solidity * m.liftSlopePerRad / 2
  const thrustCoefficient = (lambda: number) => k * (pitchRad * (1 / 3 + mu * mu / 2) - lambda / 2)
  const lambda = inflow === 'empirical-descent-v1' && mu < empiricalInflowMaximumAdvance ? solveEmpiricalInflow(thrustCoefficient, axialMps / tip) : solveInflow(thrustCoefficient, axialMps / tip, mu)
  const ct = thrustCoefficient(lambda), area = Math.PI * radiusM * radiusM, dynamic = m.airDensityKgM3 * area * tip * tip
  const cq = lambda * ct + solidity * m.profileDragCoefficient / 8 * (1 + 4.6 * mu * mu)
  return { thrustN: ct * dynamic, torqueNm: cq * dynamic * radiusM, inflowRatio: lambda, advanceRatio: mu }
}

/** Blade pitch that produces a thrust at a rotor speed and climb rate, inverting the same BEM rotor. */
export function collectiveForThrust(thrustN: number, speedRadS: number, axialMps: number, inPlaneMps: number, radiusM: number = helicopterModel.rotorRadiusM, solidity: number = helicopterModel.rotorSolidity) {
  const m = helicopterModel
  if (![thrustN, speedRadS, axialMps, inPlaneMps, radiusM, solidity].every(Number.isFinite) || speedRadS < 0 || radiusM <= 0 || solidity <= 0) {
    throw new RangeError('Invalid rotor operating point')
  }
  const tip = speedRadS * radiusM
  if (tip < 1) return 0
  const ct = thrustN / (m.airDensityKgM3 * Math.PI * radiusM * radiusM * tip * tip), mu = Math.min(0.5, Math.abs(inPlaneMps) / tip)
  const lambda = solveInflow(() => ct, axialMps / tip, mu)
  return (2 * ct / (solidity * m.liftSlopePerRad) + lambda / 2) / (1 / 3 + mu * mu / 2)
}

const vector = (v: unknown): v is SensorVector => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
const cross = (a: SensorVector, b: SensorVector): SensorVector => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

export function validateHelicopterActuators(a: number[]) {
  const m = helicopterModel
  if (!Array.isArray(a) || a.length !== 5 || !a.every(Number.isFinite) || a[0]! < m.collectiveRad[0] || a[0]! > m.collectiveRad[1] || Math.abs(a[1]!) > m.cyclicRad || Math.abs(a[2]!) > m.cyclicRad || Math.abs(a[3]!) > m.tailPitchRad || a[4]! < 0 || a[4]! > 1) {
    throw new RangeError('Invalid helicopter collective, cyclic, tail pitch or throttle')
  }
}

export interface HelicopterPlantOptions {
  positionM?: SensorVector
  rotorSpeedRadS?: number
  /** Declared motor power limit as a function of plant time, W. */
  motorPowerW?: (atS: number) => number
  /** Main rotor induced inflow. Omitted keeps momentum theory, which has no solution in steep descent. */
  inflow?: RotorInflowModel
}

export function createHelicopterPlant(options: HelicopterPlantOptions = {}): VehiclePlant {
  const m = helicopterModel, powerLimit = options.motorPowerW ?? (() => m.maximumMotorPowerW), inflow = options.inflow ?? 'momentum'
  if (inflow !== 'momentum' && inflow !== 'empirical-descent-v1') throw new RangeError('Invalid helicopter inflow model')
  let positionM = [...(options.positionM ?? [0, 0, 0])] as SensorVector, velocityMps: SensorVector = [0, 0, 0], accelerationMps2: SensorVector = [0, 0, 0]
  if (!vector(positionM) || positionM[2] > 0) throw new RangeError('Invalid initial helicopter state')
  let quaternionWxyz: Quaternion = [1, 0, 0, 0], angularRateRadS: SensorVector = [0, 0, 0], timeS = 0
  let rotorSpeedRadS = options.rotorSpeedRadS ?? 0
  if (!Number.isFinite(rotorSpeedRadS) || rotorSpeedRadS < 0 || rotorSpeedRadS > m.nominalRotorSpeedRadS * 2) throw new RangeError('Invalid initial helicopter rotor speed')
  // Servo positions: collective, longitudinal and lateral cyclic, tail pitch. Disk tilt forward and right.
  let servos = [0, 0, 0, 0], diskForwardRad = 0, diskRightRad = 0
  let onSurface = positionM[2] >= 0, details: VehiclePlantState['details'] = {}
  function snapshot(): VehiclePlantState {
    return {
      positionM: [positionM[0], positionM[1], positionM[2]],
      velocityMps: [velocityMps[0], velocityMps[1], velocityMps[2]],
      accelerationMps2: [accelerationMps2[0], accelerationMps2[1], accelerationMps2[2]],
      quaternionWxyz: [quaternionWxyz[0], quaternionWxyz[1], quaternionWxyz[2], quaternionWxyz[3]],
      angularRateRadS: [angularRateRadS[0], angularRateRadS[1], angularRateRadS[2]],
      onSurface,
      details: { ...details },
    }
  }
  {
    const hover = bladeElementRotor(0, rotorSpeedRadS, m.rotorRadiusM, m.rotorSolidity, 0, 0)
    details = { rotorSpeedRadS, mainThrustN: hover.thrustN, mainTorqueNm: hover.torqueNm, motorTorqueNm: 0, tailThrustN: 0, diskForwardRad, diskRightRad, collectiveRad: 0, powerW: m.avionicsW }
  }
  return {
    snapshot,
    step(actuators: number[], dtS: number, environment: VehicleEnvironment) {
      validateHelicopterActuators(actuators)
      if (!Number.isFinite(dtS) || dtS <= 0 || dtS > 0.01 || !environment || !vector(environment.windMps) || !vector(environment.currentMps) || environment.windMps.some(n => Math.abs(n) > 25)) throw new RangeError('Invalid helicopter plant step')
      timeS += dtS
      const servoBlend = 1 - Math.exp(-dtS / m.servoTimeConstantS)
      servos = servos.map((n, i) => n + (actuators[i]! - n) * servoBlend)
      const [collective, cyclicForward, cyclicRight, tailPitch] = servos as [number, number, number, number]
      const relative = rotateNedToBody(quaternionWxyz, velocityMps.map((n, i) => n - environment.windMps[i]!) as SensorVector)
      const [u, v, w] = relative, [p, q, r] = angularRateRadS
      const main = bladeElementRotor(collective, rotorSpeedRadS, m.rotorRadiusM, m.rotorSolidity, -w, Math.hypot(u, v), inflow)
      const tailSpeed = rotorSpeedRadS * m.tailGearRatio, tailAxial = v - r * m.tailArmM
      const tail = bladeElementRotor(tailPitch, tailSpeed, m.tailRadiusM, m.tailSolidity, tailAxial, Math.hypot(u, w))
      // Motor: throttle scales a current-limited torque, then the declared power limit caps it.
      const available = Math.min(m.maximumMotorTorqueNm, Math.max(0, powerLimit(timeS)) / Math.max(rotorSpeedRadS, 1))
      const motorTorqueNm = actuators[4]! * available
      const shaftLoad = main.torqueNm + tail.torqueNm * m.tailGearRatio
      rotorSpeedRadS = Math.max(0, rotorSpeedRadS + dtS * (motorTorqueNm - shaftLoad) / m.rotorInertiaKgM2)
      // Flapping: first order toward cyclic, gyroscopic lag behind body rates, flapback with advance ratio.
      const tau = 16 / (m.lockNumber * Math.max(rotorSpeedRadS, 20)), tip = Math.max(rotorSpeedRadS * m.rotorRadiusM, 1)
      const flap = 2 * (4 * collective / 3 - main.inflowRatio)
      const forwardTarget = cyclicForward - flap * u / tip, rightTarget = cyclicRight - flap * v / tip
      const blend = 1 - Math.exp(-dtS / tau)
      diskForwardRad += q * dtS + (forwardTarget - diskForwardRad) * blend
      diskRightRad += -p * dtS + (rightTarget - diskRightRad) * blend
      diskForwardRad = Math.max(-0.3, Math.min(0.3, diskForwardRad)); diskRightRad = Math.max(-0.3, Math.min(0.3, diskRightRad))
      const n = [diskForwardRad, diskRightRad, -1], norm = Math.hypot(...n)
      const thrust = n.map(x => main.thrustN * x / norm) as SensorVector
      const hub = cross([0, 0, -m.mastHeightM], thrust)
      const spring: SensorVector = [m.hubStiffnessNmRad * diskRightRad, -m.hubStiffnessNmRad * diskForwardRad, 0]
      const tailForce: SensorVector = [0, tail.thrustN, 0], tailMoment = cross([-m.tailArmM, 0, 0], tailForce)
      const drag = relative.map((n, i) => -0.5 * m.airDensityKgM3 * m.fuselageDragAreaM2[i]! * n * Math.abs(n)) as SensorVector
      const inertia = m.inertiaKgM2
      const torque = [0, 1, 2].map(i => hub[i]! + spring[i]! + tailMoment[i]! - m.fuselageRateDampingNms[i]! * angularRateRadS[i]!) as SensorVector
      // The motor's reaction on the fuselage yaws it nose right.
      torque[2] += motorTorqueNm
      const momentum = angularRateRadS.map((x, i) => x * inertia[i]!) as SensorVector, gyroscopic = cross(angularRateRadS, momentum)
      angularRateRadS = angularRateRadS.map((x, i) => x + dtS * (torque[i]! - gyroscopic[i]!) / inertia[i]!) as SensorVector
      if (onSurface) angularRateRadS = angularRateRadS.map(x => x * Math.exp(-dtS * 20)) as SensorVector
      const angle = Math.hypot(...angularRateRadS) * dtS, scale = angle < 1e-10 ? dtS / 2 : Math.sin(angle / 2) * dtS / angle
      quaternionWxyz = normalizeQuaternion(multiplyQuaternion(quaternionWxyz, [Math.cos(angle / 2), angularRateRadS[0] * scale, angularRateRadS[1] * scale, angularRateRadS[2] * scale]))
      const forceBody = [0, 1, 2].map(i => thrust[i]! + tailForce[i]! + drag[i]!) as SensorVector
      const forceNed = rotateBodyToNed(quaternionWxyz, forceBody)
      accelerationMps2 = [forceNed[0] / m.massKg, forceNed[1] / m.massKg, forceNed[2] / m.massKg + m.gravityMps2]
      if (onSurface && accelerationMps2[2] >= 0) {
        // Skids carry the weight; friction holds the helicopter while it is not lifting.
        accelerationMps2 = [-8 * velocityMps[0], -8 * velocityMps[1], 0]
        if (Math.hypot(velocityMps[0], velocityMps[1]) < 0.05) { velocityMps = [0, 0, 0]; accelerationMps2 = [0, 0, 0] }
      }
      velocityMps = velocityMps.map((x, i) => x + accelerationMps2[i]! * dtS) as SensorVector
      positionM = positionM.map((x, i) => x + velocityMps[i]! * dtS) as SensorVector
      onSurface = positionM[2] >= 0
      if (onSurface) { positionM[2] = 0; velocityMps[2] = Math.min(0, velocityMps[2]) }
      const powerW = m.avionicsW + motorTorqueNm * rotorSpeedRadS
      details = { rotorSpeedRadS, mainThrustN: main.thrustN, mainTorqueNm: main.torqueNm, motorTorqueNm, tailThrustN: tail.thrustN, diskForwardRad, diskRightRad, collectiveRad: collective, advanceRatio: main.advanceRatio, inflowRatio: main.inflowRatio, powerW, motorPowerLimitW: powerLimit(timeS) }
      if (![...positionM, ...velocityMps, ...angularRateRadS, rotorSpeedRadS].every(Number.isFinite) || Math.hypot(...angularRateRadS) > 20 || Math.hypot(...velocityMps) > 40 || rotorSpeedRadS > 250) throw new RangeError('Helicopter model diverged')
      return snapshot()
    },
  }
}
