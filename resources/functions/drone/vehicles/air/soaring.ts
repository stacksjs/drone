/**
 * Thermal soaring for the simulated fixed-wing trainer while it holds a paused loiter.
 *
 * Lift is estimated from total energy: the climb rate plus the airspeed change expressed as height,
 * minus the energy the propeller added, plus the sink the declared glide polar predicts at the
 * current airspeed and bank. What remains is the vertical motion of the air itself.
 *
 * Once the lift has averaged above `entryLiftMps` and then passed its peak, the aircraft cuts the
 * throttle and circles the strongest-lift position it just flew over. Each step it re-centres on the
 * lift-weighted centroid of the positions it flew over the last full circle: where the air rose
 * more, the circle moves. With even lift all round, the centroid is the circle's own centre, so a
 * centred circle stays put. It leaves the thermal at the ceiling, or once a full circle averages
 * less than `exitLiftMps` after `minimumClimbS`. It never trades height below a floor: falling under
 * it restores the powered loiter at once, and the floor must be cleared by a margin to start again.
 * Entry also waits `settleS` after the pause begins: the throttle step at the pause reads as false
 * lift until the airspeed derivative settles. Later airspeed changes are part of total energy and
 * need no such wait.
 *
 * The polar comes from the trainer's declared aerodynamic coefficients, not from a measured glider.
 */
import { airModel } from './plant'

export const airSoaringConfig = Object.freeze({
  speedMps: 10.5,
  orbitRadiusM: 24,
  /** Bank limit while circling, rad. The trainer's ordinary limit is 0.5 rad. */
  bankLimitRad: 0.6,
  /** Drop below the recent peak lift that marks the core as passed, m/s. */
  peakDropMps: 0.1,
  /** Window over which the peak is tracked, s. */
  peakWindowS: 3,
  entryLiftMps: 0.4,
  exitLiftMps: 0.1,
  averagingS: 1,
  minimumClimbS: 12,
  /** Height above the origin at which climbing stops, and the margin below it before re-entry. */
  ceilingM: 70,
  reentryMarginM: 10,
  /** Fastest the circle centre may move, m/s. */
  centreSlewMps: 1.5,
  /** The floor sits this far below the height at which the pause began. */
  floorDropM: 5,
  /** Height to clear above the floor before circling can start. */
  floorMarginM: 2,
  /** Time after the pause begins before lift estimates are trusted for entry, s. */
  settleS: 5,
  /** Lift estimate and airspeed derivative filter time constants, s. */
  liftTauS: 0.4,
  speedRateTauS: 0.4,
  /**
   * How far the lift estimate trails the air the aircraft flew through, s: both filters plus half the
   * averaging window. The strongest lift is placed where the aircraft was that long before.
   */
  estimateLagS: 1.3,
})
export type AirSoaringConfig = typeof airSoaringConfig

export const maximumSoaringBankRad = Math.PI / 2 - 1e-3

/** Steady sink rate of the declared trainer at an airspeed and bank, from its lift and drag model. */
export function airSinkPolarMps(speedMps: number, bankRad: number): number {
  if (!Number.isFinite(speedMps) || speedMps <= 0 || !Number.isFinite(bankRad) || Math.abs(bankRad) >= maximumSoaringBankRad) {
    throw new RangeError('Invalid airspeed or bank angle for sink polar')
  }
  const q = 0.5 * airModel.densityKgM3 * speedMps ** 2
  const lift = airModel.massKg * airModel.gravityMps2 / (q * airModel.areaM2 * Math.cos(bankRad))
  const alpha = (lift - 0.25) / 4.8
  const drag = 0.04 + 0.06 * lift ** 2 + 0.8 * Math.sin(alpha) ** 2
  return speedMps * drag / (lift * Math.cos(bankRad))
}

export interface ThermalCentringInput {
  atS: number
  positionM: [number, number]
  heightM: number
  /** Height below which soaring stops and the powered loiter resumes. */
  floorHeightM: number
  /** Whether flight is steady enough for the lift estimate to start circling. */
  steady: boolean
  /** Estimated vertical air motion, up positive. */
  liftMps: number
}
export interface ThermalCentringState { mode: 'search' | 'climb', centreM: [number, number] | null, averageLiftMps: number, reason: string }

const maxSoaringBuffer = 4096

export function createThermalCentring(config: AirSoaringConfig = airSoaringConfig) {
  if (!config || typeof config !== 'object') throw new RangeError('Invalid thermal centring config')
  const cfg: AirSoaringConfig = { ...config }
  if (![
      cfg.speedMps, cfg.orbitRadiusM, cfg.bankLimitRad, cfg.peakDropMps, cfg.peakWindowS,
      cfg.entryLiftMps, cfg.exitLiftMps, cfg.averagingS, cfg.minimumClimbS, cfg.ceilingM,
      cfg.reentryMarginM, cfg.centreSlewMps, cfg.floorDropM, cfg.floorMarginM,
      cfg.settleS, cfg.liftTauS, cfg.speedRateTauS, cfg.estimateLagS,
    ].every(Number.isFinite)
    || cfg.speedMps <= 0 || cfg.orbitRadiusM <= 0 || cfg.bankLimitRad <= 0 || cfg.bankLimitRad >= maximumSoaringBankRad
    || cfg.peakDropMps < 0 || cfg.peakWindowS <= 0 || cfg.averagingS <= 0 || cfg.minimumClimbS < 0
    || cfg.reentryMarginM < 0 || cfg.centreSlewMps < 0 || cfg.floorDropM < 0 || cfg.floorMarginM < 0
    || cfg.settleS < 0 || cfg.liftTauS <= 0 || cfg.speedRateTauS <= 0 || cfg.estimateLagS < 0
    || cfg.exitLiftMps > cfg.entryLiftMps) {
    throw new RangeError('Invalid thermal centring config')
  }
  const circleS = 2 * Math.PI * cfg.orbitRadiusM / cfg.speedMps
  let samples: { atS: number, x: number, y: number, lift: number }[] = []
  let positions: { atS: number, x: number, y: number }[] = []
  let mode: 'search' | 'climb' = 'search', centre: [number, number] | null = null, enteredAtS = 0, lastAtS: number | null = null, reason = 'searching'
  const average = (fromS: number) => {
    let total = 0, count = 0
    for (let i = samples.length - 1; i >= 0; i--) {
      const s = samples[i]!
      if (s.atS < fromS) break
      total += s.lift
      count++
    }
    return count ? total / count : 0
  }
  return {
    reset() {
      samples = []; positions = []; mode = 'search'; centre = null; enteredAtS = 0; lastAtS = null; reason = 'searching'
    },
    step(input: ThermalCentringInput): ThermalCentringState {
      if (![input.atS, ...input.positionM, input.heightM, input.floorHeightM, input.liftMps].every(Number.isFinite) || typeof input.steady !== 'boolean' || (lastAtS !== null && input.atS <= lastAtS)) throw new RangeError('Invalid thermal centring input')
      const dtS = lastAtS === null ? 0 : input.atS - lastAtS
      lastAtS = input.atS
      positions.push({ atS: input.atS, x: input.positionM[0], y: input.positionM[1] })
      const positionWindowS = Math.max(cfg.peakWindowS, circleS) + cfg.estimateLagS + 1
      const positionCutoff = input.atS - positionWindowS
      let dropPositions = 0
      while (dropPositions < positions.length && (positions[dropPositions]!.atS < positionCutoff || positions.length - dropPositions > maxSoaringBuffer)) dropPositions++
      if (dropPositions > 0) positions.splice(0, dropPositions)
      // Attribute lift at input.atS to the aircraft position estimateLagS seconds earlier.
      const laggedTargetS = input.atS - cfg.estimateLagS
      let laggedPos = positions[positions.length - 1]!
      for (let i = positions.length - 1; i >= 0; i--) {
        laggedPos = positions[i]!
        if (laggedPos.atS <= laggedTargetS) break
      }
      samples.push({ atS: input.atS, x: laggedPos.x, y: laggedPos.y, lift: input.liftMps })
      const sampleCutoff = input.atS - Math.max(circleS, cfg.peakWindowS, cfg.averagingS)
      let dropSamples = 0
      while (dropSamples < samples.length && (samples[dropSamples]!.atS < sampleCutoff || samples.length - dropSamples > maxSoaringBuffer)) dropSamples++
      if (dropSamples > 0) samples.splice(0, dropSamples)
      const shortLift = average(input.atS - cfg.averagingS)
      if (mode === 'search') {
        const peakCutoff = input.atS - cfg.peakWindowS
        let peak = samples[samples.length - 1]!
        for (let i = 0; i < samples.length; i++) {
          const sample = samples[i]!
          if (sample.atS < peakCutoff) continue
          if (sample.lift > peak.lift || (sample.atS >= peakCutoff && peak.atS < peakCutoff)) peak = sample
        }
        const passedPeak = peak !== samples[samples.length - 1] && input.liftMps < peak.lift - cfg.peakDropMps
        if (input.steady && shortLift >= cfg.entryLiftMps && passedPeak && input.heightM < cfg.ceilingM - cfg.reentryMarginM && input.heightM >= input.floorHeightM + cfg.floorMarginM) {
          const core = positions.find(sample => sample.atS >= peak.atS - cfg.estimateLagS) ?? peak
          mode = 'climb'; centre = [core.x, core.y]; enteredAtS = input.atS; reason = 'lift-entered'
        }
      }
      else {
        const circleLift = average(input.atS - circleS)
        if (input.heightM >= cfg.ceilingM) { mode = 'search'; centre = null; reason = 'ceiling' }
        else if (input.heightM < input.floorHeightM) { mode = 'search'; centre = null; reason = 'height-floor' }
        else if (input.atS - enteredAtS >= cfg.minimumClimbS && circleLift < cfg.exitLiftMps) { mode = 'search'; centre = null; reason = 'lift-lost' }
        else if (input.atS - enteredAtS >= circleS && centre) {
          // Lift-weighted centroid of the last circle; the floor keeps even lift from moving it.
          const circleCutoff = input.atS - circleS
          let minLift = Infinity
          for (let i = 0; i < samples.length; i++) {
            const s = samples[i]!
            if (s.atS < circleCutoff) continue
            if (s.lift < minLift) minLift = s.lift
          }
          const floor = minLift - 0.1
          let weight = 0, weightedX = 0, weightedY = 0
          for (let i = 0; i < samples.length; i++) {
            const s = samples[i]!
            if (s.atS < circleCutoff) continue
            const w = s.lift - floor
            weight += w; weightedX += w * s.x; weightedY += w * s.y
          }
          const dx = weightedX / weight - centre[0], dy = weightedY / weight - centre[1], distance = Math.hypot(dx, dy), limit = cfg.centreSlewMps * dtS
          const scale = distance > limit ? limit / distance : 1
          centre = [centre[0] + dx * scale, centre[1] + dy * scale]
          reason = 'centring'
        }
      }
      return { mode, centreM: centre ? [...centre] : null, averageLiftMps: shortLift, reason }
    },
  }
}
