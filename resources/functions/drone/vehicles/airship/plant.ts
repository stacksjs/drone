import type { SensorVector } from '../../sensors/types'
import type { Quaternion } from '../../estimation/frames'
import type { VehicleEnvironment, VehiclePlant, VehiclePlantState } from '../types'
import { multiplyQuaternion, normalizeQuaternion } from '../../estimation/frames'
import { rotateBodyToNed, rotateNedToBody } from '../../controls/physics'

/**
 * Fictional non-rigid helium airship, about 4.6 m by 1.75 m, experimentally unqualified.
 *
 * The body origin is the centre of buoyancy, BODY_FRD. The envelope holds a fixed helium mass. Its
 * volume follows the ideal gas law against an elastic differential pressure, so climbing or solar
 * superheat expands it, raising lift and pressure together. Added mass uses Lamb's prolate spheroid
 * coefficients for this fineness ratio. Unequal added mass gives the destabilizing Munk moment,
 * which tail fins oppose. Weight acts at the gondola centre of gravity below the centre of
 * buoyancy, which gives the pendulum restoring moment. The ISA troposphere sets ambient air.
 */
export const airshipModel = Object.freeze({
  structureMassKg: 7.78,
  envelopeVolumeM3: 7.4,
  lengthM: 4.6,
  diameterM: 1.75,
  originEllipsoidHeightM: 100,
  heliumGasConstant: 2077.1,
  airGasConstant: 287.05,
  gravityMps2: 9.80665,
  /** Differential pressure at the reference volume, and envelope stiffness per unit volume strain. */
  referencePressurePa: 300,
  envelopeStiffnessPa: 20000,
  /** Lamb coefficients for fineness 2.6: axial, transverse and rotational. */
  addedMassCoefficients: Object.freeze([0.14, 0.76, 0.4] as const),
  inertiaKgM2: Object.freeze([3, 10, 10] as const),
  centerOfGravityBelowM: 0.25,
  /** Fin yaw/pitch stiffness as a multiple of the Munk coefficient; above 1 is weathercock stable. */
  finStabilityRatio: 1.3,
  surgeDragCoefficient: 0.04,
  crossflowDragCoefficient: 0.6,
  linearDampingNsM: 0.1,
  angularDampingNms: Object.freeze([0.5, 2, 2] as const),
  propellerArmM: Object.freeze([0, 0.6, 0.6] as const),
  maximumPropellerThrustN: 5,
  maximumVectorRad: Math.PI / 2,
  vectorTimeConstantS: 0.15,
  vectorRateRadS: 2,
  sternArmM: 2.3,
  maximumSternThrustN: 1.5,
  heliumThermalTimeConstantS: 30,
  avionicsW: 5,
})

export interface AirshipAtmosphere { pressurePa: number, temperatureK: number, densityKgM3: number }
/** ISA troposphere at a geometric height above the WGS84 ellipsoid, treated as geopotential here. */
export function isaAtmosphere(heightM: number): AirshipAtmosphere {
  if (!Number.isFinite(heightM) || heightM < -500 || heightM > 11000) throw new RangeError('Height outside the modeled troposphere')
  const temperatureK = 288.15 - 0.0065 * heightM, pressurePa = 101325 * (temperatureK / 288.15) ** 5.25588
  return { pressurePa, temperatureK, densityKgM3: pressurePa / (airshipModel.airGasConstant * temperatureK) }
}

/** Helium mass that fills the reference volume at reference pressure, at the origin, without superheat. */
export const airshipHeliumMassKg = (() => {
  const air = isaAtmosphere(airshipModel.originEllipsoidHeightM)
  return (air.pressurePa + airshipModel.referencePressurePa) * airshipModel.envelopeVolumeM3 / (airshipModel.heliumGasConstant * air.temperatureK)
})()

/**
 * Envelope state for an ambient atmosphere and helium temperature. Solves
 * (p_air + dP0 + E (V - V0) / V0) V = m R T for V, the positive root of a quadratic.
 */
export function airshipEnvelope(air: AirshipAtmosphere, heliumTemperatureK: number) {
  if (!Number.isFinite(heliumTemperatureK) || heliumTemperatureK < 150 || heliumTemperatureK > 400) throw new RangeError('Invalid helium temperature')
  const { envelopeVolumeM3: v0, envelopeStiffnessPa: e, referencePressurePa: dp0, gravityMps2: g } = airshipModel
  const a = e / v0, b = air.pressurePa + dp0 - e, c = airshipHeliumMassKg * airshipModel.heliumGasConstant * heliumTemperatureK
  const volumeM3 = (-b + Math.sqrt(b * b + 4 * a * c)) / (2 * a)
  const differentialPressurePa = dp0 + e * (volumeM3 - v0) / v0
  const buoyancyN = air.densityKgM3 * g * volumeM3
  const weightN = (airshipModel.structureMassKg + airshipHeliumMassKg) * g
  return { volumeM3, differentialPressurePa, buoyancyN, weightN, heavinessN: weightN - buoyancyN }
}

const vector = (v: unknown): v is SensorVector => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
const cross = (a: SensorVector, b: SensorVector): SensorVector => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

export function validateAirshipActuators(a: number[]) {
  const m = airshipModel
  if (!Array.isArray(a) || a.length !== 4 || !a.every(Number.isFinite) || Math.abs(a[0]!) > m.maximumPropellerThrustN || Math.abs(a[1]!) > m.maximumPropellerThrustN || Math.abs(a[2]!) > m.maximumVectorRad || Math.abs(a[3]!) > m.maximumSternThrustN) {
    throw new RangeError('Invalid airship port, starboard, vector angle or stern thrust')
  }
}

/** Body force and torque from the propellers at a vector angle (positive tilts thrust upward) and the stern thruster. */
export function airshipPropulsion(port: number, starboard: number, vectorRad: number, stern: number) {
  const [, y, z] = airshipModel.propellerArmM, c = Math.cos(vectorRad), s = Math.sin(vectorRad)
  const sides: [SensorVector, number][] = [[[0, -y, z], port], [[0, y, z], starboard]]
  const forceN: SensorVector = [0, stern, 0], torqueNm: SensorVector = [0, 0, -airshipModel.sternArmM * stern]
  for (const [arm, thrust] of sides) {
    const f: SensorVector = [thrust * c, 0, -thrust * s], t = cross(arm, f)
    for (let i = 0; i < 3; i++) { forceN[i]! += f[i]!; torqueNm[i]! += t[i]! }
  }
  return { forceN, torqueNm }
}

export interface AirshipPlantOptions {
  positionM?: SensorVector
  /** Declared helium superheat over ambient as a function of plant time, K. */
  superheatK?: (atS: number) => number
}

export function createAirshipPlant(options: AirshipPlantOptions = {}): VehiclePlant {
  const m = airshipModel, superheat = options.superheatK ?? (() => 0)
  let positionM = [...(options.positionM ?? [0, 0, 0])] as SensorVector, velocityMps: SensorVector = [0, 0, 0], accelerationMps2: SensorVector = [0, 0, 0]
  if (!vector(positionM) || positionM[2] > 0 || positionM[2] < -200) throw new RangeError('Invalid initial airship state')
  let quaternionWxyz: Quaternion = [1, 0, 0, 0], angularRateRadS: SensorVector = [0, 0, 0], vectorRad = 0, timeS = 0
  let heliumTemperatureK = isaAtmosphere(m.originEllipsoidHeightM - positionM[2]).temperatureK
  let onSurface = positionM[2] >= 0, details: VehiclePlantState['details'] = {}
  const displacedAirKg = isaAtmosphere(m.originEllipsoidHeightM).densityKgM3 * m.envelopeVolumeM3
  const mass = m.structureMassKg + airshipHeliumMassKg
  const effectiveMass: SensorVector = [mass + m.addedMassCoefficients[0] * displacedAirKg, mass + m.addedMassCoefficients[1] * displacedAirKg, mass + m.addedMassCoefficients[1] * displacedAirKg]
  const a = m.lengthM / 2, b = m.diameterM / 2
  const addedRotational = m.addedMassCoefficients[2] * displacedAirKg * (a * a + b * b) / 5
  const inertia: SensorVector = [m.inertiaKgM2[0], m.inertiaKgM2[1] + addedRotational, m.inertiaKgM2[2] + addedRotational]
  const munk = effectiveMass[1] - effectiveMass[0]
  const describe = (air: AirshipAtmosphere, envelope: ReturnType<typeof airshipEnvelope>, relative: SensorVector, powerW: number) => {
    details = { volumeM3: envelope.volumeM3, envelopePressurePa: envelope.differentialPressurePa, heavinessN: envelope.heavinessN, heliumTemperatureK, ambientTemperatureK: air.temperatureK, ambientPressurePa: air.pressurePa, superheatK: heliumTemperatureK - air.temperatureK, airspeedMps: Math.hypot(...relative), surgeAirspeedMps: relative[0], swayAirspeedMps: relative[1], vectorRad, powerW }
  }
  {
    const air = isaAtmosphere(m.originEllipsoidHeightM - positionM[2])
    describe(air, airshipEnvelope(air, heliumTemperatureK), [0, 0, 0], m.avionicsW)
  }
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
  return {
    snapshot,
    step(actuators: number[], dtS: number, environment: VehicleEnvironment) {
      validateAirshipActuators(actuators)
      if (!Number.isFinite(dtS) || dtS <= 0 || dtS > 0.01 || !environment || !vector(environment.windMps) || !vector(environment.currentMps) || environment.windMps.some(n => Math.abs(n) > 20)) throw new RangeError('Invalid airship plant step')
      timeS += dtS
      const air = isaAtmosphere(m.originEllipsoidHeightM - positionM[2])
      const target = air.temperatureK + superheat(timeS)
      if (!Number.isFinite(target)) throw new RangeError('Invalid declared superheat')
      heliumTemperatureK += (target - heliumTemperatureK) * (1 - Math.exp(-dtS / m.heliumThermalTimeConstantS))
      const envelope = airshipEnvelope(air, heliumTemperatureK)
      // The vectoring servo follows a first-order lag with a rate limit.
      const step = (actuators[2]! - vectorRad) * (1 - Math.exp(-dtS / m.vectorTimeConstantS))
      vectorRad += Math.max(-m.vectorRateRadS * dtS, Math.min(m.vectorRateRadS * dtS, step))
      const relative = rotateNedToBody(quaternionWxyz, velocityMps.map((n, i) => n - environment.windMps[i]!) as SensorVector)
      const [u, v, w] = relative, q = 0.5 * air.densityKgM3
      const sideArea = Math.PI * a * b, frontal = envelope.volumeM3 ** (2 / 3)
      const drag: SensorVector = [
        -q * frontal * m.surgeDragCoefficient * u * Math.abs(u) - m.linearDampingNsM * u,
        -q * sideArea * m.crossflowDragCoefficient * v * Math.abs(v) - m.linearDampingNsM * v,
        -q * sideArea * m.crossflowDragCoefficient * w * Math.abs(w) - m.linearDampingNsM * w,
      ]
      const propulsion = airshipPropulsion(actuators[0]!, actuators[1]!, vectorRad, actuators[3]!)
      // Weight at the centre of gravity, buoyancy at the origin.
      const weightBody = rotateNedToBody(quaternionWxyz, [0, 0, envelope.weightN]), buoyancyBody = rotateNedToBody(quaternionWxyz, [0, 0, -envelope.buoyancyN])
      const pendulum = cross([0, 0, m.centerOfGravityBelowM], rotateNedToBody(quaternionWxyz, [0, 0, m.structureMassKg * m.gravityMps2]))
      // Munk moment (Kirchhoff) and the opposing fin moment, plus rate damping growing with airspeed.
      const munkTorque: SensorVector = [0, munk * u * w, -munk * u * v]
      const finTorque: SensorVector = [0, -m.finStabilityRatio * munk * u * w, m.finStabilityRatio * munk * u * v]
      const torque = [0, 1, 2].map(i => propulsion.torqueNm[i]! + pendulum[i]! + munkTorque[i]! + finTorque[i]! - m.angularDampingNms[i]! * (1 + Math.abs(u)) * angularRateRadS[i]!) as SensorVector
      const momentum = angularRateRadS.map((n, i) => n * inertia[i]!) as SensorVector, gyroscopic = cross(angularRateRadS, momentum)
      angularRateRadS = angularRateRadS.map((n, i) => n + dtS * (torque[i]! - gyroscopic[i]!) / inertia[i]!) as SensorVector
      if (onSurface) angularRateRadS = angularRateRadS.map(n => n * Math.exp(-dtS * 6)) as SensorVector
      const angle = Math.hypot(...angularRateRadS) * dtS, scale = angle < 1e-10 ? dtS / 2 : Math.sin(angle / 2) * dtS / angle
      quaternionWxyz = normalizeQuaternion(multiplyQuaternion(quaternionWxyz, [Math.cos(angle / 2), angularRateRadS[0] * scale, angularRateRadS[1] * scale, angularRateRadS[2] * scale]))
      const forceBody = [0, 1, 2].map(i => propulsion.forceN[i]! + drag[i]! + weightBody[i]! + buoyancyBody[i]!) as SensorVector
      // Per-axis effective mass in body axes, including added mass, then back to NED.
      accelerationMps2 = rotateBodyToNed(quaternionWxyz, forceBody.map((n, i) => n / effectiveMass[i]!) as SensorVector)
      if (onSurface && accelerationMps2[2] > 0) {
        accelerationMps2 = [0, 1, 2].map(i => i === 2 ? 0 : accelerationMps2[i]! - 2 * velocityMps[i]!) as SensorVector
      }
      velocityMps = velocityMps.map((n, i) => n + accelerationMps2[i]! * dtS) as SensorVector
      positionM = positionM.map((n, i) => n + velocityMps[i]! * dtS) as SensorVector
      onSurface = positionM[2] >= 0
      if (onSurface) { positionM[2] = 0; velocityMps[2] = Math.min(0, velocityMps[2]) }
      const powerW = m.avionicsW + [actuators[0]!, actuators[1]!].reduce((sum, t) => sum + 6 * Math.abs(t) ** 1.5, 0) + 8 * Math.abs(actuators[3]!) ** 1.5
      describe(air, envelope, relative, powerW)
      if (![...positionM, ...velocityMps, ...angularRateRadS].every(Number.isFinite) || Math.hypot(...angularRateRadS) > 10 || Math.hypot(...velocityMps) > 30) throw new RangeError('Airship model diverged')
      return snapshot()
    },
  }
}
