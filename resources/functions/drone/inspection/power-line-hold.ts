/**
 * Station hold beside a power line, flown with the owned multirotor controller.
 *
 * The span planner takes a declared position bound as the tracking error budget in its conductor
 * clearance. This check flies the nominal owned multirotor at a station with the plan's design wind
 * blowing straight toward the conductors, the worst direction, with deterministic gusts. It reports
 * the largest excursion toward the line, while the wind builds and once it has settled, against that
 * bound. An optional GNSS outage shows what the controller does without fresh position: it inhibits
 * its outputs after its observation limit, so no GNSS-denied hold exists to plan with.
 *
 * The airframe is the nominal owned model, not a measured inspection vehicle, and the wind is a
 * declared profile, not a measured gust spectrum. Nothing here is flight evidence.
 */
import type { PowerLinePlan } from './power-line'
import { simulateMultirotor } from '../controls/simulation'

export interface PowerLineHoldOptions {
  /** Gust amplitude as a fraction of the design wind speed, 0 to 1. Default 0.3. */
  gustFraction?: number
  /** Run length, 20 to 60 s. Default 40. */
  seconds?: number
  /** GNSS outage of this length starting halfway through the run. Default none. */
  gnssOutageMs?: number
}

export interface PowerLineHoldCheck {
  windMps: number
  gustMps: number
  towardLineNed: [number, number]
  positionBoundM: number
  /** Largest excursion toward the line while the wind builds, the first 8 s after it starts. */
  onsetExcursionM: number
  /** Largest excursion toward the line over the second half of the run, before any outage. */
  settledExcursionM: number
  /** Excursion toward the line at the end of the hold window, to tell a slow drift from a held position. */
  finalExcursionM: number
  maxTiltRad: number
  /** Conductor clearance left over the plan's requirement once excess excursion is taken off. */
  spareClearanceM: number
  inhibitedAtMs: number | null
  inhibitReason: string | null
  holds: boolean
  reasons: ('position-bound-exceeded' | 'cannot-hold-wind' | 'gnss-outage-inhibits')[]
}

const windFromMs = 2000

export function checkPowerLineStationHold(plan: PowerLinePlan, options: PowerLineHoldOptions = {}): PowerLineHoldCheck {
  const gustFraction = options.gustFraction ?? 0.3, seconds = options.seconds ?? 40, outageMs = options.gnssOutageMs ?? 0
  if (!(gustFraction >= 0 && gustFraction <= 1) || !Number.isInteger(seconds) || seconds < 20 || seconds > 60 || !Number.isSafeInteger(outageMs) || outageMs < 0 || outageMs > seconds * 500)
    throw new RangeError('Invalid station hold check: gust fraction 0 to 1, 20 to 60 s, outage at most half the run')
  const station = plan.stations[0]
  if (!station) throw new RangeError('Plan has no station')
  const windMps = plan.config.wind.speedMps, gustMps = gustFraction * windMps
  if (windMps > 20) throw new RangeError('Design wind above the declared wind limit of 20 m/s')
  // The station heading faces the line, so that is where the wind pushes the vehicle.
  const toward: [number, number] = [Math.cos(station.headingRad), Math.sin(station.headingRad)]
  const outageFromMs = seconds * 500
  const run = simulateMultirotor({
    scenario: 'hover',
    seconds,
    wind: { meanMps: [toward[0] * windMps, toward[1] * windMps, 0], gustMps, fromMs: windFromMs },
    ...(outageMs > 0 ? { gnssOutage: { fromMs: outageFromMs, toMs: outageFromMs + outageMs } } : {}),
  })
  const excursion = (row: typeof run.trace[number]) => (row.positionM[0] - row.targetM[0]) * toward[0] + (row.positionM[1] - row.targetM[1]) * toward[1]
  const holdEndMs = outageMs > 0 ? outageFromMs : seconds * 1000 + 1
  const within = (from: number, to: number) => run.trace.filter(row => row.atMs >= from && row.atMs < to)
  const peak = (rows: typeof run.trace) => Math.max(0, ...rows.map(excursion))
  const onsetEndMs = Math.min(windFromMs + 8000, holdEndMs)
  const onsetExcursionM = peak(within(windFromMs, onsetEndMs))
  const settledStartMs = Math.min(Math.max(windFromMs + 8000, holdEndMs / 2), Math.max(windFromMs, holdEndMs - 2000))
  const settledRows = within(settledStartMs, holdEndMs)
  const settledExcursionM = peak(settledRows)
  const finalRow = settledRows.at(-1) ?? run.trace.at(-1)
  const finalExcursionM = finalRow ? Math.max(0, excursion(finalRow)) : 0
  const positionBoundM = plan.config.clearance.positionBoundM
  const worst = Math.max(onsetExcursionM, settledExcursionM)
  const spareClearanceM = plan.minimumConductorClearanceM - plan.requiredConductorClearanceM - Math.max(0, worst - positionBoundM)
  const reasons: PowerLineHoldCheck['reasons'] = []
  if (worst > positionBoundM) reasons.push('position-bound-exceeded')
  // A position that keeps moving downwind over the settled window is not held at all.
  const trailingCount = Math.min(settledRows.length, Math.max(2, Math.ceil(settledRows.length / 4)))
  const trailingRows = settledRows.slice(-trailingCount)
  const earlyRows = settledRows.slice(0, Math.max(1, settledRows.length - trailingCount))
  const trailingMean = trailingRows.length ? trailingRows.reduce((s, r) => s + Math.max(0, excursion(r)), 0) / trailingRows.length : finalExcursionM
  const earlyMean = earlyRows.length ? earlyRows.reduce((s, r) => s + Math.max(0, excursion(r)), 0) / earlyRows.length : 0
  if ((finalExcursionM > 3 * positionBoundM && finalExcursionM >= settledExcursionM - 1e-9)
    || (trailingMean > 3 * positionBoundM && trailingMean > earlyMean + positionBoundM)) {
    reasons.push('cannot-hold-wind')
  }
  const inhibitedAtMs = run.metrics.firstInhibitMs
  if (outageMs > 0 && inhibitedAtMs !== null && inhibitedAtMs >= outageFromMs) reasons.push('gnss-outage-inhibits')
  return {
    windMps,
    gustMps,
    towardLineNed: toward,
    positionBoundM,
    onsetExcursionM,
    settledExcursionM,
    finalExcursionM,
    maxTiltRad: run.metrics.maxTiltRad,
    spareClearanceM,
    inhibitedAtMs,
    inhibitReason: inhibitedAtMs === null ? null : (run.control as { reason?: string } | null)?.reason ?? null,
    holds: reasons.length === 0 && spareClearanceM >= 0,
    reasons,
  }
}
