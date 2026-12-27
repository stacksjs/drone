import type { RigidBodyState } from '../controls/physics'
import { rotateBodyToNed, rotateNedToBody } from '../controls/physics'
import { multirotorModel } from '../controls/model'
import type { SensorVector } from '../sensors/types'

export const weatherProfiles = ['calm', 'shower', 'front', 'squall', 'high-wind', 'station-loss', 'replayed'] as const
export type WeatherProfile = typeof weatherProfiles[number]
/** Invented limits for this small simulated vehicle, not guidance for a real one. */
export const weatherModel = Object.freeze({
  periodMs: 500, delayMs: 100, uncertaintyMs: 1, ageMs: 1200, gapMs: 600,
  launchWindMps: 1.2, launchGustMps: 1.6, returnWindMps: 1.8, returnGustMps: 2.3,
  settleMs: 1500, recoverMs: 10_000, faultAtMs: 15_000, transitions: 8,
})
export interface WeatherPacket {
  version: 1
  evidence: 'modeled-pad-weather'
  stationId: string
  sequence: number
  capturedAtMs: number
  deliveredAtMs: number
  windMps: number
  gustMps: number
  precipitation: boolean
}
type WeatherReason = 'weather-unavailable' | 'weather-recovery-required' | 'weather-limit-exceeded' | 'weather-not-settled'

function ramp(atMs: number, startMs: number, endMs: number) { return Math.min(1, Math.max(0, (atMs - startMs) / (endMs - startMs))) }
/** The air itself. The host sees only delayed station packets, never these values. */
export function weatherTruth(profile: WeatherProfile, atMs: number) {
  const passing = ramp(atMs, 14_000, 20_000) - ramp(atMs, 40_000, 46_000)
  // A squall is beyond what the recorded controller can hold within its clearance.
  const storm = profile === 'high-wind' ? 2.7 : profile === 'front' ? 2.7 * passing : profile === 'squall' ? 4.2 * passing : 0
  const windMps = 0.3 + 0.05 * Math.sin(atMs / 1700) + storm
  return { windMps, gustMps: windMps + 0.2 + 0.2 * storm, precipitation: profile === 'shower' && atMs >= 15_000 && atMs < 30_000 }
}

/**
 * Friction and leg support while the ground carries weight. The bare plant has
 * neither, so a vehicle landing tilted into wind would slide away. The wind load
 * on a landed vehicle is assumed to stay within friction.
 */
export function legReaction(truth: RigidBodyState, dtS = 0.02) {
  const { massKg, gravityMps2 } = multirotorModel
  const lift = -rotateBodyToNed(truth.quaternionWxyz, [0, 0, -truth.motorsN.reduce((sum, n) => sum + n, 0)])[2]
  const normalN = Math.max(0, massKg * gravityMps2 - lift)
  const [north, east] = truth.velocityMps, speed = Math.hypot(north, east)
  const stepS = Number.isFinite(dtS) && dtS > 0 ? dtS : 0.02
  const frictionN = speed === 0 ? 0 : Math.min(0.6 * normalN, massKg * speed / stepS) / speed
  const down = rotateNedToBody(truth.quaternionWxyz, [0, 0, 1]), share = normalN / (massKg * gravityMps2)
  const level = (tilt: number, rate: number) => Math.max(-0.16 * normalN, Math.min(0.16 * normalN, share * (3 * tilt - 0.6 * rate)))
  return {
    forceN: [-frictionN * north, -frictionN * east, 0] as SensorVector,
    torqueNm: [level(-down[1], truth.angularRateRadS[0]), level(down[0], truth.angularRateRadS[1]), 0] as SensorVector,
  }
}

/** An independent station and the host's launch and return checks. */
export function createWeatherDomain(profile: WeatherProfile) {
  if (!weatherProfiles.includes(profile)) throw new TypeError('Invalid weather profile')
  const queue: WeatherPacket[] = []
  let now = -1, lastObservedAt = -1, sequence = 0, latest: WeatherPacket | null = null, first: WeatherPacket | null = null
  let accepted: WeatherPacket | null = null, clearSinceMs: number | null = null, exceeded = false, latch: 'weather-replayed' | null = null
  const transitions: { atMs: number, reason: WeatherReason | null }[] = []
  let totalTransitions = 0
  let lastReason: WeatherReason | '' | null = null

  const beyond = (packet: WeatherPacket, windMps: number, gustMps: number) => packet.precipitation || !Number.isFinite(packet.windMps) || !Number.isFinite(packet.gustMps) || packet.windMps > windMps || packet.gustMps > gustMps
  const fresh = (nowMs: number) => accepted !== null && Number.isFinite(nowMs) && accepted.capturedAtMs <= nowMs && nowMs - accepted.capturedAtMs + weatherModel.uncertaintyMs <= weatherModel.ageMs
  function launchReason(nowMs: number): WeatherReason | '' {
    if (latch) return 'weather-recovery-required'
    if (!fresh(nowMs)) return 'weather-unavailable'
    if (beyond(accepted!, weatherModel.launchWindMps, weatherModel.launchGustMps)) return 'weather-limit-exceeded'
    if (clearSinceMs === null || accepted!.capturedAtMs - clearSinceMs < (exceeded ? weatherModel.recoverMs : weatherModel.settleMs)) return 'weather-not-settled'
    return ''
  }
  return {
    /** Runs with the plant clock, including while the host is silent. */
    tick(nowMs: number) {
      if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs <= now) throw new RangeError('Invalid weather clock')
      now = nowMs
      if (nowMs % weatherModel.periodMs === 0) {
        sequence++
        const faulted = nowMs >= weatherModel.faultAtMs
        if (!(profile === 'station-loss' && faulted)) {
          const truth = weatherTruth(profile, nowMs)
          const packet: WeatherPacket = { version: 1, evidence: 'modeled-pad-weather', stationId: 'pad-weather', sequence, capturedAtMs: nowMs, deliveredAtMs: nowMs + weatherModel.delayMs, windMps: Math.round(truth.windMps * 10) / 10, gustMps: Math.round(truth.gustMps * 10) / 10, precipitation: truth.precipitation }
          first ??= packet
          // A replayed packet keeps its original identity and capture time.
          queue.push(profile === 'replayed' && faulted ? { ...first, deliveredAtMs: packet.deliveredAtMs } : packet)
        }
      }
      while (queue[0] && queue[0].deliveredAtMs <= nowMs) latest = queue.shift()!
    },
    observe(nowMs: number) {
      if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs < lastObservedAt) throw new RangeError('Invalid weather observation clock')
      lastObservedAt = nowMs
      if (latest && latest !== accepted) {
        if (latest.capturedAtMs > nowMs || !Number.isFinite(latest.windMps) || !Number.isFinite(latest.gustMps) || latest.windMps < 0 || latest.gustMps < latest.windMps || (accepted && (latest.sequence <= accepted.sequence || latest.capturedAtMs <= accepted.capturedAtMs))) latch = 'weather-replayed'
        else {
          const gap = accepted !== null && latest.capturedAtMs - accepted.capturedAtMs > weatherModel.gapMs
          if (beyond(latest, weatherModel.launchWindMps, weatherModel.launchGustMps)) {
            clearSinceMs = null
            exceeded = true
          }
          else if (gap || clearSinceMs === null) clearSinceMs = latest.capturedAtMs
          accepted = latest
        }
      }
      const reason = launchReason(nowMs)
      if (reason === lastReason) return
      lastReason = reason
      totalTransitions++
      if (transitions.length < weatherModel.transitions) transitions.push({ atMs: nowMs, reason: reason || null })
    },
    launchReason,
    /** Wider limits than launch, so a flight is not turned back by a brief change. */
    returnReason(nowMs: number): Exclude<WeatherReason, 'weather-not-settled'> | '' {
      if (latch) return 'weather-recovery-required'
      if (!fresh(nowMs)) return 'weather-unavailable'
      return beyond(accepted!, weatherModel.returnWindMps, weatherModel.returnGustMps) ? 'weather-limit-exceeded' : ''
    },
    /** Wind on the airborne vehicle, or the ground holding a landed one. */
    disturbance(nowMs: number, truth: RigidBodyState, dtS = 0.004) {
      return truth.groundContact ? legReaction(truth, dtS) : { windMps: [0, weatherTruth(profile, nowMs).windMps, 0] as SensorVector }
    },
    snapshot() { return structuredClone({ profile, accepted, latch, launchReason: lastReason || null, transitions, totalTransitions }) },
  }
}
export type WeatherDomain = ReturnType<typeof createWeatherDomain>
