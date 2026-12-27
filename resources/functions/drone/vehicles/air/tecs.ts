/**
 * Total energy control for the simulated fixed-wing trainer.
 *
 * Specific total energy rate (gravity times climb rate plus airspeed times its rate) is a throttle
 * problem: only propulsion adds or removes total energy. The specific energy balance rate between
 * potential and kinetic energy is a pitch problem: pitch trades one for the other at constant total
 * energy. Separating the two lets a climb hold airspeed and a speed change hold height, instead of
 * each loop fighting the other. Near the minimum airspeed the balance weight moves entirely to speed,
 * so pitch never trades the last margin above stall for height.
 *
 * The constants are declared for the fictional trainer, not identified from any airframe.
 */
export const tecsConfig = Object.freeze({
  /** Climb and sink rate limits, m/s. Full throttle sustains the climb rate at cruise in this model. */
  maxClimbMps: 1.8,
  maxSinkMps: 1.5,
  /** Airspeed rate limit, m/s². */
  maxAccelerationMps2: 1,
  /** Airspeed error to acceleration demand, 1/s. */
  speedGain: 0.4,
  /** Level-flight throttle at cruise. The integrator absorbs the remaining trim error. */
  cruiseThrottle: 0.3,
  /** Throttle per unit specific total energy rate error, per W/kg, and its integral gain. */
  throttleDamping: 0.03,
  throttleIntegralGain: 0.006,
  throttleIntegralLimit: 0.3,
  /** Pitch per unit specific energy balance rate error, rad per W/kg, and its integral gain. */
  pitchDamping: 0.004,
  pitchIntegralGain: 0.002,
  pitchIntegralLimit: 0.06,
  minimumPitchRad: -0.14,
  maximumPitchRad: 0.22,
  /** Below minimum airspeed plus this margin the balance weight ramps fully to airspeed. */
  underspeedMarginMps: 2,
  /** Airspeed derivative filter time constant, s. */
  speedRateTauS: 0.4,
})

export interface TecsInput {
  dtS: number
  heightM: number
  climbRateMps: number
  airspeedMps: number
  /** Demanded climb rate before limits, m/s; the caller's height guidance supplies it. */
  climbDemandMps: number
  airspeedDemandMps: number
  minimumAirspeedMps: number
  gravityMps2: number
  /** Pitch at which the wing carries the weight in level flight at the current airspeed. */
  trimPitchRad: number
}

export interface TecsOutput {
  throttle: number
  pitchRad: number
  /** 0 balances height only, 1 equally, 2 airspeed only. */
  speedWeight: number
  underspeed: boolean
  totalEnergyRateErrorWKg: number
  balanceRateErrorWKg: number
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))

export function createTecs(config = tecsConfig) {
  if (!config || typeof config !== 'object'
    || ![
      config.maxClimbMps, config.maxSinkMps, config.maxAccelerationMps2, config.speedGain,
      config.cruiseThrottle, config.throttleDamping, config.throttleIntegralGain, config.throttleIntegralLimit,
      config.pitchDamping, config.pitchIntegralGain, config.pitchIntegralLimit,
      config.minimumPitchRad, config.maximumPitchRad, config.underspeedMarginMps, config.speedRateTauS,
    ].every(Number.isFinite)
    || !(config.speedRateTauS > 0) || !(config.underspeedMarginMps > 0) || !(config.maxClimbMps > 0) || !(config.maxSinkMps > 0) || !(config.maxAccelerationMps2 > 0)
    || config.speedGain < 0 || config.cruiseThrottle < 0 || config.cruiseThrottle > 1
    || config.throttleDamping < 0 || config.throttleIntegralGain < 0 || config.throttleIntegralLimit < 0
    || config.pitchDamping < 0 || config.pitchIntegralGain < 0 || config.pitchIntegralLimit < 0
    || !(config.minimumPitchRad < config.maximumPitchRad)) {
    throw new RangeError('Invalid TECS configuration')
  }
  const cfg = { ...config }
  let throttleIntegral = 0, pitchIntegral = 0, lastAirspeed: number | null = null, speedRate = 0
  return {
    reset() { throttleIntegral = 0; pitchIntegral = 0; lastAirspeed = null; speedRate = 0 },
    state() { return { throttleIntegral, pitchIntegral, speedRateMps2: speedRate } },
    step(input: TecsInput): TecsOutput {
      const values = [input.dtS, input.heightM, input.climbRateMps, input.airspeedMps, input.climbDemandMps, input.airspeedDemandMps, input.minimumAirspeedMps, input.gravityMps2, input.trimPitchRad]
      if (!values.every(Number.isFinite) || input.dtS <= 0 || input.dtS > 0.1 || input.airspeedMps < 0 || input.gravityMps2 <= 0) throw new RangeError('Invalid TECS input')
      const g = input.gravityMps2, speed = Math.max(1, input.airspeedMps), dt = input.dtS
      if (lastAirspeed !== null) speedRate += (dt / (cfg.speedRateTauS + dt)) * ((input.airspeedMps - lastAirspeed) / dt - speedRate)
      lastAirspeed = input.airspeedMps

      const underspeedFloor = input.minimumAirspeedMps + cfg.underspeedMarginMps
      const speedWeight = 1 + clamp((underspeedFloor - input.airspeedMps) / cfg.underspeedMarginMps, 0, 1)
      const underspeed = speedWeight > 1
      // In underspeed, height is not allowed to ask for energy the airspeed needs.
      const climbDemand = clamp(input.climbDemandMps, -cfg.maxSinkMps, underspeed ? 0 : cfg.maxClimbMps)
      const accelerationDemand = clamp((input.airspeedDemandMps - input.airspeedMps) * cfg.speedGain, -cfg.maxAccelerationMps2, cfg.maxAccelerationMps2)

      const totalRateDemand = g * climbDemand + speed * accelerationDemand
      const totalRate = g * input.climbRateMps + speed * speedRate
      const totalRateError = totalRateDemand - totalRate
      const fullClimbRate = g * cfg.maxClimbMps, idleSinkRate = g * cfg.maxSinkMps
      const feedforward = totalRateDemand >= 0
        ? cfg.cruiseThrottle + totalRateDemand / fullClimbRate * (1 - cfg.cruiseThrottle)
        : cfg.cruiseThrottle * (1 + totalRateDemand / idleSinkRate)
      const unclampedThrottle = feedforward + cfg.throttleDamping * totalRateError + throttleIntegral
      // Conditional integration: only integrate toward the throttle range, and never wind up while underspeed forces full throttle.
      if ((!underspeed || totalRateError < 0) && (unclampedThrottle < 1 || totalRateError < 0) && (unclampedThrottle > 0 || totalRateError > 0))
        throttleIntegral = clamp(throttleIntegral + cfg.throttleIntegralGain * totalRateError * dt, -cfg.throttleIntegralLimit, cfg.throttleIntegralLimit)
      const throttle = underspeed ? 1 : clamp(feedforward + cfg.throttleDamping * totalRateError + throttleIntegral, 0, 1)

      const balanceRateDemand = g * climbDemand * (2 - speedWeight) - speed * accelerationDemand * speedWeight
      const balanceRate = g * input.climbRateMps * (2 - speedWeight) - speed * speedRate * speedWeight
      const balanceRateError = balanceRateDemand - balanceRate
      const pitchFeedforward = (2 - speedWeight) * climbDemand / speed - accelerationDemand / g
      const unclampedPitch = input.trimPitchRad + pitchFeedforward + cfg.pitchDamping * balanceRateError + pitchIntegral
      if ((unclampedPitch < cfg.maximumPitchRad || balanceRateError < 0) && (unclampedPitch > cfg.minimumPitchRad || balanceRateError > 0))
        pitchIntegral = clamp(pitchIntegral + cfg.pitchIntegralGain * balanceRateError * dt, -cfg.pitchIntegralLimit, cfg.pitchIntegralLimit)
      const pitchRad = clamp(input.trimPitchRad + pitchFeedforward + cfg.pitchDamping * balanceRateError + pitchIntegral, cfg.minimumPitchRad, cfg.maximumPitchRad)
      return { throttle, pitchRad, speedWeight, underspeed, totalEnergyRateErrorWKg: totalRateError, balanceRateErrorWKg: balanceRateError }
    },
  }
}
