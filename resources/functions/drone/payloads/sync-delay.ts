import { payloadLimits } from './types'

/** Only for a rejected exchange. Bound the worker stamp in parent time using
 * a fresh Linux monotonic sample, without assuming matching process origins. */
export function describeRejectedSync(sent: number, received: number, workerMs: number, now: () => number, clock: { nowNs: () => bigint }): string {
  const unavailable = ', worker timestamp split unavailable'
  try {
    const before = now(), sample = Number(clock.nowNs()) / 1e6, after = now()
    if (![sent, received, workerMs, before, sample, after].every(Number.isFinite)
      || workerMs < 0 || sample < workerMs || received < sent || before < received
      || after < before || after - before > 2 * payloadLimits.clockUncertaintyMs) return unavailable

    // Intersect the independently mapped stamp with the observed transit interval.
    const age = sample - workerMs
    const earliest = Math.max(sent, before - age), latest = Math.min(received, after - age)
    if (earliest > latest) return unavailable
    // Round outwards so printed bounds never imply extra precision.
    const range = (low: number, high: number) => '[' + Math.floor(low * 1000) / 1000 + ', ' + Math.ceil(high * 1000) / 1000 + '] ms'
    return ', before worker timestamp ' + range(earliest - sent, latest - sent)
      + ', after worker timestamp ' + range(received - latest, received - earliest)
  }
  catch {
    // A diagnostic clock failure must not replace the original rejection.
    return unavailable
  }
}
