import type { Quaternion } from '../estimation/frames'
import type { SensorVector } from '../sensors/types'
import type { Motors } from './model'
import type { PlantMismatch, RigidBodyState } from './physics'
import { multirotorModel as model, validVector } from './model'
import { plantMismatchLimits } from './physics'

/**
 * A second multirotor plant that shares no equations or integrator with `physics.ts`. It reads only the
 * declared airframe numbers, sums forces rotor by rotor, carries attitude as a rotation matrix and
 * integrates every state together with fourth-order Runge-Kutta.
 *
 * - `reference-rigid-v1` has the assumptions of the recorded plant, so the two must converge.
 * - `reference-rotor-v1` replaces commanded thrust with rotor speed, blade-element and momentum-theory
 *   inflow, rotor in-plane drag, rotor inertia, battery sag, ground effect and quadratic body drag.
 *
 * The rotor and battery numbers are invented for a 10 inch propeller. Nothing here was measured.
 */
export const referencePlants = ['reference-rigid-v1', 'reference-rotor-v1'] as const
export type ReferencePlant = typeof referencePlants[number]
/** How the rotor plant's drive turns a thrust command into throttle. */
export const referenceDrives = ['open-loop', 'bus-compensated-v1'] as const
export type ReferenceDrive = typeof referenceDrives[number]

const airDensity = 1.225, radiusM = 0.127, discM2 = Math.PI * radiusM ** 2
const solidity = 0.11, liftSlope = 5.7, thrustPerSpeed2 = 1e-5
/** Static thrust coefficient and hover inflow ratio fix the blade pitch that gives the declared thrust. */
const staticCt = thrustPerSpeed2 / (airDensity * discM2 * radiusM ** 2), staticInflow = Math.sqrt(staticCt / 2)
export const referenceRotor = Object.freeze({
  airDensityKgM3: airDensity,
  radiusM,
  solidity,
  liftSlopePerRad: liftSlope,
  staticThrustNS2: thrustPerSpeed2,
  bladePitchRad: 3 * (2 * staticCt / (solidity * liftSlope) + staticInflow / 2),
  /** Profile torque that completes the declared reaction torque per newton at static thrust. */
  profileTorqueNmS2: thrustPerSpeed2 * (model.reactionTorqueM - staticInflow * radiusM),
  inertiaKgM2: 8.5e-5,
  inPlaneDragNS2PerM: 1e-4,
  hubAboveCenterM: 0.03,
  bodyDragAreaM2: 0.03,
  /** An open-loop throttle maps to thrust correctly only at this bus voltage. */
  calibratedBusV: 15.2,
  openCircuitV: 15.2,
  internalResistanceOhm: 0.05,
  driveEfficiency: 0.75,
  /** Filter on the bus voltage a compensated drive measures. */
  busFilterS: 0.1,
})

/** Front-right, rear-right, rear-left, front-left, with the sign of the yaw reaction on the body. */
const rotors = [[1, 1, 1], [-1, 1, -1], [-1, -1, 1], [1, -1, -1]] as const

/**
 * Induced velocity where blade-element thrust equals momentum-theory thrust. `climbMps` is air moving
 * down through the disc because the rotor climbs, `edgewiseMps` is in the disc plane.
 */
export function rotorInflow(speedRadS: number, climbMps: number, edgewiseMps: number) {
  const r = referenceRotor, tip = speedRadS * r.radiusM
  if (![speedRadS, climbMps, edgewiseMps].every(Number.isFinite) || speedRadS < 0) throw new RangeError('Invalid rotor state')
  if (tip < 1) return { thrustN: 0, inducedMps: 0, momentumValid: true }
  const blade = (induced: number) => airDensity * discM2 * tip * solidity * liftSlope / 2 * (tip * r.bladePitchRad / 3 - (climbMps + induced) / 2)
  if (blade(0) <= 0) return { thrustN: 0, inducedMps: 0, momentumValid: true }
  const momentum = (induced: number) => 2 * airDensity * discM2 * induced * Math.hypot(edgewiseMps, climbMps + induced)
  // Blade thrust falls and momentum thrust rises with inflow above any descent speed.
  let low = Math.max(0, -climbMps), high = low + tip
  if (blade(low) <= momentum(low)) { high = low; low = 0 }
  for (let i = 0; i < 50; i++) {
    const middle = (low + high) / 2
    if (blade(middle) > momentum(middle)) low = middle
    else high = middle
  }
  const inducedMps = (low + high) / 2, thrustN = Math.max(0, blade(inducedMps))
  // Momentum theory stops describing the flow as a rotor descends into its own wake.
  return { thrustN, inducedMps, momentumValid: climbMps > -0.5 * Math.sqrt(thrustN / (2 * airDensity * discM2)) }
}

/** Bus voltage that supplies this electrical power, or half the open-circuit voltage at the limit. */
export function batteryBusVoltage(openCircuitV: number, powerW: number) {
  const discriminant = openCircuitV ** 2 - 4 * referenceRotor.internalResistanceOhm * powerW
  return (openCircuitV + Math.sqrt(Math.max(0, discriminant))) / 2
}

export interface ReferencePlantInput {
  plant: ReferencePlant
  positionM?: SensorVector
  plantMismatch?: PlantMismatch
  /** Open-circuit battery voltage for the rotor plant, 13.2..16.8 V. */
  openCircuitV?: number
  /** Omitted means an open-loop throttle. */
  drive?: ReferenceDrive
}

function mismatch(input: PlantMismatch = {}) {
  const keys = Object.keys(plantMismatchLimits) as (keyof PlantMismatch)[]
  if (!input || typeof input !== 'object' || Object.keys(input).some(key => !keys.includes(key as keyof PlantMismatch))) throw new RangeError('Invalid reference plant mismatch')
  const scale = (key: keyof PlantMismatch) => {
    const n = input[key] ?? 1, [low, high] = plantMismatchLimits[key]
    if (!Number.isFinite(n) || n < low || n > high) throw new RangeError('Invalid reference plant mismatch')
    return n
  }
  return { massKg: model.massKg * scale('massScale'), inertia: model.inertiaKgM2.map(n => n * scale('inertiaScale')), lagS: model.motorTimeConstantS * scale('motorTimeConstantScale'), thrustScale: scale('thrustScale') }
}

export function createReferencePlant(input: ReferencePlantInput) {
  if (!referencePlants.includes(input.plant)) throw new RangeError('Unknown reference plant')
  const rotorPlant = input.plant === 'reference-rotor-v1', r = referenceRotor, body = mismatch(input.plantMismatch)
  const openCircuitV = input.openCircuitV ?? r.openCircuitV
  if (!Number.isFinite(openCircuitV) || openCircuitV < 13.2 || openCircuitV > 16.8 || input.openCircuitV !== undefined && !rotorPlant) throw new RangeError('Invalid reference battery voltage')
  if (input.drive !== undefined && (!rotorPlant || !referenceDrives.includes(input.drive))) throw new RangeError('Invalid reference drive')
  const compensated = input.drive === 'bus-compensated-v1'
  let measuredBusV = openCircuitV
  const start = input.positionM ?? [0, 0, -1]
  if (!validVector(start)) throw new RangeError('Invalid reference initial position')
  // Position 0-2, velocity 3-5, body-to-NED matrix by rows 6-14, body rate 15-17, rotor thrust or speed 18-21.
  let state = [...start, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]
  // Full throttle gives the declared maximum static thrust at 13.2 V, the lowest supported battery.
  const fullThrottle = 13.2, topSpeedPerV = Math.sqrt(model.maxMotorThrustN / r.staticThrustNS2) / fullThrottle
  let accelerationMps2: SensorVector = [0, 0, 0], groundContact = false, thrustsN: Motors = [0, 0, 0, 0]
  let minimumBusV = openCircuitV, outsideMomentumTheorySteps = 0

  function forces(s: number[], command: Motors, wind: SensorVector) {
    const [p, q, w] = s.slice(15, 18) as SensorVector
    const airNed = [0, 1, 2].map(i => s[3 + i]! - wind[i]!)
    const air = [0, 1, 2].map(i => airNed[0]! * s[6 + i]! + airNed[1]! * s[9 + i]! + airNed[2]! * s[12 + i]!)
    const force = [0, 0, 0], torque = [0, 0, 0], thrusts = [0, 0, 0, 0], loads = [0, 0, 0, 0]
    let powerW = 0, spin = 0, valid = true
    const speeds = s.slice(18)
    for (const [i, [front, right, yaw]] of rotors.entries()) {
      const x = front * model.armProjectionM, y = right * model.armProjectionM, z = rotorPlant ? -r.hubAboveCenterM : 0
      let along = 0, across = 0, thrust = speeds[i]! * body.thrustScale, reaction = thrust * model.reactionTorqueM
      if (rotorPlant) {
        const omega = Math.max(0, speeds[i]!), u = air[0]! + q * z - w * y, v = air[1]! + w * x - p * z, down = air[2]! + p * y - q * x
        const flow = rotorInflow(omega, -down, Math.hypot(u, v))
        // Ground effect, limited to half a radius where the image-source model ends.
        const heightM = Math.max(r.radiusM / 2, -(s[2]! + s[12]! * x + s[13]! * y + s[14]! * z))
        thrust = flow.thrustN * body.thrustScale / (1 - (r.radiusM / (4 * heightM)) ** 2)
        reaction = omega > 1 ? Math.max(0, flow.thrustN * (flow.inducedMps - down) / omega + r.profileTorqueNmS2 * omega ** 2) * body.thrustScale : 0
        along = -r.inPlaneDragNS2PerM * omega * u; across = -r.inPlaneDragNS2PerM * omega * v
        valid &&= flow.momentumValid
        powerW += reaction * omega / r.driveEfficiency
        spin -= yaw * r.inertiaKgM2 * omega
      }
      thrusts[i] = thrust; loads[i] = reaction
      force[0]! += along; force[1]! += across; force[2]! -= thrust
      torque[0]! += -y * thrust - z * across; torque[1]! += z * along + x * thrust; torque[2]! += x * across - y * along + yaw * reaction
    }
    const busV = rotorPlant ? batteryBusVoltage(openCircuitV, powerW) : 0
    // Throttle cannot exceed the bus, so a sagging battery still limits the highest thrust.
    const throttle = (n: number) => Math.min(1, Math.sqrt(n / model.maxMotorThrustN) * fullThrottle / (compensated ? measuredBusV : r.calibratedBusV))
    const motorRate = speeds.map((n, i) => ((rotorPlant ? throttle(command[i]!) * busV * topSpeedPerV : command[i]!) - n) / body.lagS)
    if (rotorPlant) {
      const speed = Math.hypot(...air), drag = airDensity / 2 * r.bodyDragAreaM2 * speed
      for (let i = 0; i < 3; i++) force[i]! -= drag * air[i]!
      // Accelerating a rotor pushes back on the body, and tilting its spin axis precesses it.
      for (const [i, [,, yaw]] of rotors.entries()) torque[2]! += yaw * r.inertiaKgM2 * motorRate[i]!
      torque[0]! -= q * spin; torque[1]! += p * spin
    }
    return { force, torque, thrusts, motorRate, airNed, busV, valid }
  }

  function derivative(s: number[], command: Motors, wind: SensorVector, external: SensorVector, twist: SensorVector) {
    const f = forces(s, command, wind), [p, q, w] = s.slice(15, 18) as SensorVector, [ix, iy, iz] = body.inertia as SensorVector
    const acceleration = [0, 1, 2].map(i => {
      const row = 6 + 3 * i, lift = s[row]! * f.force[0]! + s[row + 1]! * f.force[1]! + s[row + 2]! * f.force[2]!
      return (lift + external[i]! - (rotorPlant ? 0 : model.linearDragKgPerS * f.airNed[i]!)) / body.massKg + (i === 2 ? model.gravityMps2 : 0)
    })
    const turn = [0, 1, 2].flatMap(i => {
      const [a, b, c] = s.slice(6 + 3 * i, 9 + 3 * i) as SensorVector
      return [b * w - c * q, c * p - a * w, a * q - b * p]
    })
    const spinUp = [
      (f.torque[0]! + twist[0] - model.angularDragNms * p - (iz - iy) * q * w) / ix,
      (f.torque[1]! + twist[1] - model.angularDragNms * q - (ix - iz) * w * p) / iy,
      (f.torque[2]! + twist[2] - model.angularDragNms * w - (iy - ix) * p * q) / iz,
    ]
    return [...s.slice(3, 6), ...acceleration, ...turn, ...spinUp, ...f.motorRate]
  }

  function squareUp(s: number[]) {
    const x = s.slice(6, 9), y = s.slice(9, 12), length = Math.hypot(...x)
    const a = x.map(n => n / length), dot = a.reduce((sum, n, i) => sum + n * y[i]!, 0), rest = y.map((n, i) => n - dot * a[i]!), size = Math.hypot(...rest)
    const b = rest.map(n => n / size)
    s.splice(6, 9, ...a, ...b, a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!)
  }

  function snapshot(): RigidBodyState {
    const m = state.slice(6, 15) as [number, number, number, number, number, number, number, number, number]
    // Largest component first, so no division approaches zero at any attitude.
    const squares = [1 + m[0] + m[4] + m[8], 1 + m[0] - m[4] - m[8], 1 - m[0] + m[4] - m[8], 1 - m[0] - m[4] + m[8]]
    const best = squares.indexOf(Math.max(...squares)), n = 2 * Math.sqrt(squares[best]!)
    const wx = (m[7] - m[5]) / n, wy = (m[2] - m[6]) / n, wz = (m[3] - m[1]) / n, xy = (m[1] + m[3]) / n, xz = (m[2] + m[6]) / n, yz = (m[5] + m[7]) / n
    const quaternionWxyz = ([[n / 4, wx, wy, wz], [wx, n / 4, xy, xz], [wy, xy, n / 4, yz], [wz, xz, yz, n / 4]] as Quaternion[])[best]!
    return { positionM: state.slice(0, 3) as SensorVector, velocityMps: state.slice(3, 6) as SensorVector, angularRateRadS: state.slice(15, 18) as SensorVector, accelerationMps2: [...accelerationMps2], quaternionWxyz, motorsN: [...thrustsN], groundContact }
  }

  return {
    snapshot,
    /** What limits this plant's result: sag, and steps that momentum theory does not describe. */
    limits: () => ({ minimumBusV: rotorPlant ? minimumBusV : null, outsideMomentumTheorySteps }),
    step(command: Motors, dtS: number, disturbance: { windMps?: SensorVector, forceN?: SensorVector, torqueNm?: SensorVector } = {}): RigidBodyState {
      const wind = disturbance.windMps ?? [0, 0, 0], external = disturbance.forceN ?? [0, 0, 0], twist = disturbance.torqueNm ?? [0, 0, 0]
      if (!Array.isArray(command) || command.length !== 4 || !command.every(n => Number.isFinite(n) && n >= 0 && n <= model.maxMotorThrustN)) throw new RangeError('Invalid reference motor command')
      if (!Number.isFinite(dtS) || dtS <= 0 || dtS > 0.01 || ![wind, external, twist].every(validVector)) throw new RangeError('Invalid reference step or disturbance')
      const before = state.slice(3, 6), pieces = Math.max(1, Math.ceil(dtS / 0.002 - 1e-9)), h = dtS / pieces
      const slope = (s: number[]) => derivative(s, command, wind, external, twist)
      const ahead = (k: number[], t: number) => state.map((n, i) => n + t * k[i]!)
      for (let piece = 0; piece < pieces; piece++) {
        const a = slope(state), b = slope(ahead(a, h / 2)), c = slope(ahead(b, h / 2)), d = slope(ahead(c, h))
        state = state.map((n, i) => n + h / 6 * (a[i]! + 2 * b[i]! + 2 * c[i]! + d[i]!))
        squareUp(state)
      }
      // The IMU sees the mean acceleration over the step.
      accelerationMps2 = before.map((n, i) => (state[3 + i]! - n) / dtS) as SensorVector
      groundContact = state[2]! >= 0
      if (groundContact) { state[2] = 0; state[5] = Math.min(0, state[5]!); accelerationMps2[2] = 0 }
      const now = forces(state, command, wind)
      thrustsN = now.thrusts as Motors
      if (rotorPlant) { minimumBusV = Math.min(minimumBusV, now.busV); measuredBusV += (now.busV - measuredBusV) * (1 - Math.exp(-dtS / r.busFilterS)); if (!now.valid) outsideMomentumTheorySteps++ }
      if (!state.every(n => Number.isFinite(n) && Math.abs(n) < 1e6)) throw new RangeError('Reference plant diverged')
      return snapshot()
    },
  }
}
