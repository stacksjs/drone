import { calculateFarmCosts } from './cost-ledger'
import { siteLedger, type priceSiteVisits } from './demo-site-costs'

// A lost camera run still consumes the flight, review time and one pack.
// This schedules a single immediate repeat at the same synthetic centre.
interface Strips {
  sites: number
  packs: number
  photos: number
  surveySeconds: number
  halves: { photos: number, flights: { seconds: number }[] }[]
  simulatorBlockers: string[]
}

export interface RepeatLimits {
  swapSeconds: number
  reviewSeconds: number
  moveMinutes: number
  fieldMinutes: number
  chargedPacks: number
  packSeconds: number
}

export function planFieldRepeat(strips: Strips, limits: RepeatLimits, lostFlight: number) {
  const { sites, packs, photos, halves } = strips
  const { swapSeconds, reviewSeconds, moveMinutes, fieldMinutes, chargedPacks, packSeconds } = limits
  if (sites !== 12 || packs !== 24 || photos !== 480 || halves.length !== 2
    || halves.some(half => half.flights.length !== 1 || half.photos !== 20
      || !Number.isSafeInteger(half.flights[0]!.seconds) || half.flights[0]!.seconds <= 0)
    || !Number.isSafeInteger(lostFlight) || lostFlight < 0 || lostFlight > packs
    || ![swapSeconds, reviewSeconds, moveMinutes, fieldMinutes, chargedPacks, packSeconds].every(n => Number.isSafeInteger(n) && n >= 0)
    || !swapSeconds || !reviewSeconds || swapSeconds > 3600 || reviewSeconds > 3600
    || moveMinutes > 1440 || fieldMinutes > 1440 || chargedPacks > 9999 || packSeconds > 777)
    throw new RangeError('Expected the twelve-site survey, validated visit limits and at most one loss')
  let elapsed = 0, longest = 0, firstSlot = 0, normal = 0
  const attempts = []
  for (let flight = 1; flight <= packs; flight++) {
    const site = Math.ceil(flight / 2)
    const half = halves[(flight - 1) % 2]!
    const seconds = half.flights[0]!.seconds
    longest = Math.max(longest, seconds)
    normal += seconds + (flight > 1 ? swapSeconds : 0)
    if (flight > 1 && flight % 2) elapsed += moveMinutes * 60
    for (let attempt = 1; attempt <= (flight === lostFlight ? 2 : 1); attempt++) {
      if (attempts.length) elapsed += swapSeconds
      const startSeconds = elapsed, landedSeconds = elapsed + seconds
      elapsed = landedSeconds + reviewSeconds
      attempts.push({ site, flight, attempt, pack: attempts.length + 1, firstSlot, frames: half.photos,
        startSeconds, landedSeconds, reviewedSeconds: elapsed, missing: flight === lostFlight && attempt === 1 })
    }
    firstSlot += half.photos
  }
  if (normal !== strips.surveySeconds) throw new TypeError('Schedule disagrees with the planned survey')
  const excess = { fieldSeconds: Math.max(0, elapsed - fieldMinutes * 60),
    packs: Math.max(0, attempts.length - chargedPacks), flightSeconds: Math.max(0, longest - packSeconds) }
  return { evidence: 'synthetic', physicalFlightEnabled: false, simulatorBlockers: strips.simulatorBlockers,
    lostFlight, limits, attempts, elapsedSeconds: elapsed, fieldMinutes: Math.ceil(elapsed / 60), excess,
    fitsForecast: !excess.fieldSeconds && !excess.packs && !excess.flightSeconds }
}

// Keep the rejected attempt in the ledger. With a same-site correction
// the incremental minutes are part of the existing trip, so there is
// no second journey. Keep the retry's original incidental costs.
export function compareFieldRepeat(strips: Strips, limits: RepeatLimits, lostFlight: number, shared: string,
  otherMinutes: number, bands: readonly { band: number, source: string | null, twoPackCents?: number, packCents?: number }[]) {
  if (!lostFlight || !Number.isSafeInteger(otherMinutes) || otherMinutes < 0 || otherMinutes > 4320)
    throw new RangeError('Expected one missing flight and whole minutes for the rest of the visit')
  const normal = planFieldRepeat(strips, limits, 0)
  const repeat = planFieldRepeat(strips, limits, lostFlight)
  const minutes = normal.fieldMinutes + otherMinutes
  const extraMinutes = repeat.fieldMinutes - normal.fieldMinutes
  const plans = [
    { name: 'full-return', packs: normal.attempts.length, minutes, fits: normal.fitsForecast },
    { name: 'same-site', packs: repeat.attempts.length, minutes, sameTripMinutes: extraMinutes, fits: normal.fitsForecast && repeat.fitsForecast },
  ].filter(row => row.fits)
  const offers = bands.map(({ band, source, twoPackCents, packCents }) => {
    if (!source || !twoPackCents || !plans.length) return { band, source, prices: [] }
    const ledger = siteLedger(shared, plans, twoPackCents, packCents)
    const report = calculateFarmCosts(ledger)
    const service = report.results.find(row => row.name === 'service')
    if (report.status !== 'complete' || report.evidence !== 'forecast' || report.task !== 'mapping'
      || report.currency !== 'USD' || report.requested !== 400000 || report.workItems !== 4 || !service || service.aircraft)
      throw new TypeError('Expected the four-farm mapping example')
    const prices = plans.map(({ name, packs }) => {
      const row = report.results.find(item => item.name === name)
      const trips = name === 'same-site' ? 4 : 5
      if (!row || row.attempts !== 5 || row.rejected !== 1 || row.crewMinutes !== trips * minutes + (trips === 4 ? extraMinutes : 0))
        throw new TypeError('Incomplete repeat forecast')
      return { name, trips, packs, crewMinutes: row.crewMinutes, travelCents: row.travelCents, otherCents: row.otherCents,
        purchaseCents: row.purchaseCents, firstSeasonCents: row.firstSeasonCents, seasonalCents: row.seasonalCents,
        seasonalPremiumCents: row.seasonalCents - service.seasonalCents }
    })
    return { band, source, prices, ledger }
  })
  return { evidence: 'forecast', normal, repeat, extraMinutes, otherMinutes, offers, physicalFlightEnabled: false }
}

// Use the validated layout and equipment bid from the same offline visit.
// If the baseline cannot fly on paper, no recovery forecast can qualify.
export function demoFieldRepeat(shared: string, strips: Strips & { swapSeconds: number },
  visit: ReturnType<typeof priceSiteVisits>, moveMinutes: number, window: string, packs: string,
  seconds: string, review: string, flight: number) {
  const plan = visit?.plans.find(row => row.sites === 12)
  if (!visit || !plan || !/^[1-9][0-9]{0,3}$/.test(review) || Number(review) > 3600) return null
  const { repeat, normal, offers, extraMinutes } = compareFieldRepeat(strips, {
    swapSeconds: strips.swapSeconds, moveMinutes, fieldMinutes: Number(window), chargedPacks: Number(packs),
    packSeconds: Number(seconds), reviewSeconds: Number(review),
  }, flight, shared, plan.minutes - plan.fieldMinutes, [{ band: 0, source: 'seed', twoPackCents: visit.twoPackCents }])
  const offer = offers[0]!
  const lost = repeat.attempts.find(row => row.missing)!
  const prices = offer.prices.map(row => ({
    ...row, title: row.name === 'full-return' ? 'Return another day' : 'Repeat here',
    dollars: (row.seasonalCents / 100).toFixed(2),
  }))
  const [later, now] = prices
  const difference = later && now ? later.seasonalCents - now.seasonalCents : null
  const filename = ['recovery', flight, review + 's', visit.filename].join('-')
  return {
    lost, prices, extraMinutes, required: repeat.fieldMinutes, packs: repeat.attempts.length,
    normalFits: normal.fitsForecast, fits: repeat.fitsForecast, excess: repeat.excess,
    delta: difference === null ? '' : difference === 0 ? 'Both options cost the same.'
      : 'Repeating here costs $' + (Math.abs(difference) / 100).toFixed(2) + (difference > 0 ? ' less' : ' more') + ' per season.',
    download: offer.ledger ? [{ filename, csv: 'data:text/csv;charset=utf-8,' + encodeURIComponent(offer.ledger) }] : [],
  }
}
