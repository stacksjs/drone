import { calculateFarmCosts } from './cost-ledger'

// The shared X500 seed includes two packs. Every additional pack is bought
// once and replenished between visits. A failed map consumes a full visit.
export const defaultPackCents = 6000
export function checkPackPrice(cents: number) {
  if (!Number.isSafeInteger(cents) || cents < 1 || cents > 999999) throw new RangeError('Expected 1 to 999999 USD cents per pack')
}

const demoTwoPackCents = 133239
export function siteLedger(shared: string, plans: { name: string, packs: number, minutes: number, sameTripMinutes?: number }[], twoPackCents = demoTwoPackCents, packCents = defaultPackCents) {
  checkPackPrice(packCents)
  if (!Number.isSafeInteger(twoPackCents) || twoPackCents <= 0 || twoPackCents > 100000000) throw new RangeError('Invalid two-pack price')
  return shared.trimEnd().split(/\r?\n/).flatMap((line) => {
    const fields = line.split(',')
    const [key, option] = fields
    if (key === 'shared-x500') {
      if (option !== '1' || fields[2] !== '133239') throw new Error('Unexpected shared X500 bid')
      return plans.map(({ name, packs }) => {
        if (!Number.isSafeInteger(packs) || packs < 2) throw new RangeError('Expected at least two packs')
        const eachCents = twoPackCents + (packs - 2) * packCents
        if (!Number.isSafeInteger(eachCents) || eachCents > 100000000) throw new RangeError('Aircraft cost exceeds ledger ceiling')
        return [name, option, eachCents, ...fields.slice(3)].join(',')
      })
    }
    if (option === 'shared-x500') {
      return plans.map(({ name, minutes, sameTripMinutes }) => {
        const repeat = key === 'shared-x500-repeat' && sameTripMinutes !== undefined
        if (repeat && (fields[2] !== 'farm-4' || fields[3] !== 'accepted'
          || !Number.isSafeInteger(sameTripMinutes) || sameTripMinutes < 1))
          throw new TypeError('Unexpected same-trip repeat')
        return [key!.replace('shared-x500', name), name, fields[2], fields[3],
          repeat ? sameTripMinutes : minutes, repeat ? 0 : fields[5], ...fields.slice(6)].join(',')
      })
    }
    // Keep the service and workload. Other aircraft have no corresponding schedule.
    return fields.length === 2 || ['farm-costs-v1', 'option', 'attempt', 'service'].includes(key!) || option === 'service' ? [line] : []
  }).join('\n') + '\n'
}

// Fixed 74 Wh campaign, 30% reserve and 240 W. A lower ceiling only screens
// these schedules. It cannot repartition a route or extend the seeded budget.
export const modeledPackSeconds = '777'
type SiteLayout = { longestSeconds: number, sites: number, packs: number, minutes: number }

function fieldMinutes(layout: SiteLayout, move: number) {
  return layout.minutes + (layout.sites - 1) * move
}

// Paid crew minutes can overlap. Only the survey, swaps and moves use this net window.
export function siteShortfalls(layouts: readonly SiteLayout[], move: number, windowMinutes: string, charged: string, packSeconds = modeledPackSeconds) {
  if (!/^(0|[1-9][0-9]{0,2})$/.test(packSeconds) || Number(packSeconds) > Number(modeledPackSeconds)
    || layouts.some(layout => !Number.isSafeInteger(layout.longestSeconds) || layout.longestSeconds < 1
      || !Number.isSafeInteger(layout.sites) || layout.sites < 1 || layout.sites > 1000
      || !Number.isSafeInteger(layout.packs) || layout.packs < 2 || layout.packs > 1000
      || !Number.isSafeInteger(layout.minutes) || layout.minutes < 1 || layout.minutes > 1440)
    || !Number.isSafeInteger(move) || move < 0 || move > 1440
    || !/^(0|[1-9][0-9]{0,3})$/.test(windowMinutes) || Number(windowMinutes) > 1440
    || !/^(0|[1-9][0-9]{0,3})$/.test(charged)) return null
  return layouts.map((layout) => {
    const minutes = fieldMinutes(layout, move)
    return {
      sites: layout.sites, minutes, packs: layout.packs,
      longestSeconds: layout.longestSeconds, extraSeconds: Math.max(0, layout.longestSeconds - Number(packSeconds)),
      extraMinutes: Math.max(0, minutes - Number(windowMinutes)),
      extraPacks: Math.max(0, layout.packs - Number(charged)),
    }
  })
}

export function priceSiteLayouts(shared: string, layouts: readonly SiteLayout[],
  move: number, travel: string, setup: string, processing: string, windowMinutes: string, charged: string, twoPackCents = demoTwoPackCents, packSeconds = modeledPackSeconds, packCents = defaultPackCents) {
  const gaps = siteShortfalls(layouts, move, windowMinutes, charged, packSeconds)
  if (!gaps) return null
  const inputs = [travel, setup, processing]
  if (!inputs.every(value => /^(0|[1-9][0-9]{0,3})$/.test(value) && Number(value) <= 1440)) return null
  const extra = inputs.reduce((sum, value) => sum + Number(value), 0)
  // Filter before building the ledger so excluded bids cannot enter the CSV or ranking.
  const plans = gaps.filter(gap => !gap.extraMinutes && !gap.extraPacks && !gap.extraSeconds).map(gap => ({
    fieldMinutes: gap.minutes, name: 'sites-' + gap.sites, longestSeconds: gap.longestSeconds, sites: gap.sites, packs: gap.packs, minutes: gap.minutes + extra,
  }))
  if (!plans.length) return null
  const ledger = siteLedger(shared, plans, twoPackCents, packCents)
  const report = calculateFarmCosts(ledger)
  const prices = plans.map((plan) => {
    const row = report.results.find(item => item.name === plan.name)
    if (!row || report.status !== 'complete' || row.attempts !== 5 || row.crewMinutes !== 5 * plan.minutes)
      throw new Error('Expected five complete X500 visits per layout')
    return { ...row, fieldMinutes: plan.fieldMinutes, windowMinutes: Number(windowMinutes), longestSeconds: plan.longestSeconds, sites: plan.sites, packs: plan.packs, minutes: plan.minutes, dollars: (row.seasonalCents / 100).toFixed(2) }
  })
  const service = report.results.find(row => row.name === 'service')
  if (!service) throw new Error('Expected the shared service forecast')
  return { ledger, plans, prices, twoPackCents, packCents, serviceCents: service.seasonalCents }
}

export function priceSiteVisits(shared: string, layouts: readonly SiteLayout[],
  move: number, travel: string, setup: string, processing: string, windowMinutes: string, charged: string, packSeconds = modeledPackSeconds) {
  const visit = priceSiteLayouts(shared, layouts, move, travel, setup, processing, windowMinutes, charged, undefined, packSeconds)
  if (!visit) return null
  const { ledger, plans, prices } = visit
  const lowest = Math.min(...prices.map(row => row.seasonalCents))
  const winners = prices.filter(row => row.seasonalCents === lowest).map(row => row.sites)
  const comparison = prices.length === 1 ? 'Only the ' + winners[0] + '-site layout fits the time and pack limits.'
    : winners.length === prices.length ? (prices.length === 2 ? 'Both' : 'All') + ' layouts cost the same.'
    : winners.length > 1 ? winners.join(' and ') + ' sites tie for lowest layout cost.'
    : winners[0] + (prices.length === 2 ? ' sites cost less.' : ' sites cost least.')
  const difference = lowest - visit.serviceCents
  const amount = '$' + (Math.abs(difference) / 100).toFixed(2)
  const service = difference === 0 ? 'Service matches the lowest layout cost.'
    : 'Service costs ' + amount + (difference > 0 ? ' less' : ' more') + ' per season than the cheapest included layout.'
  const prefix = 'forecast-x500' + (layouts.some(row => row.sites === 6) ? '-shared' : '')
    + (layouts.some(row => row.sites === 7) ? '-seven' : '')
    + (layouts.some(row => row.sites === 12) ? '-twelve' : '')
  return {
    prices, comparison, service, ledger, plans, twoPackCents: visit.twoPackCents,
    filename: [prefix, move, travel, setup, processing, windowMinutes + 'min', charged + 'packs', packSeconds + 's'].join('-') + '.csv',
    csv: 'data:text/csv;charset=utf-8,' + encodeURIComponent(ledger),
  }
}

export type MarkerPlan = { layout: string, observations: number, positions: number, outside: number, lostM2: number }

// Each survey needs its own synthetic observation counts.
export function validMarkerTimes(perObservation: string, perPosition: string) {
  return /^[1-9][0-9]{0,2}$/.test(perObservation) && Number(perObservation) <= 300
    && /^(0|[1-9][0-9]{0,3})$/.test(perPosition) && Number(perPosition) <= 3000
}

type Visit = Pick<NonNullable<ReturnType<typeof priceSiteLayouts>>, 'prices' | 'twoPackCents'> & { packCents?: number }

export function priceMarkerLayouts(shared: string, visit: Visit | null, markers: readonly MarkerPlan[],
  perObservation: string, perPosition: string, outside: boolean, sites: 7 | 12 = 7) {
  const plan = visit?.prices.find(p => p.sites === sites)
  if (!visit || !plan || !validMarkerTimes(perObservation, perPosition)) return null
  const options = markers.filter(m => !m.outside || outside).map((m) => {
    if (typeof m.layout !== 'string' || m.layout.length > 64 || !/^[a-z0-9-]+$/.test(m.layout)) throw new RangeError('Invalid marker layout name')
    if (!Number.isSafeInteger(m.observations) || m.observations < 0 || m.observations > 100000) throw new RangeError('Invalid marker observation count')
    if (!Number.isSafeInteger(m.positions) || m.positions < 1 || m.positions > 100000) throw new RangeError('Invalid marker count')
    const placementSeconds = m.positions * Number(perPosition)
    const reviewSeconds = m.observations * Number(perObservation)
    const seconds = reviewSeconds + placementSeconds
    const sequentialFieldMinutes = plan.fieldMinutes + Math.ceil(placementSeconds / 60)
    const maxWholeSecondsPerPosition = Math.floor((plan.windowMinutes - plan.fieldMinutes) * 60 / m.positions)
    const fieldOverrunMinutes = Math.max(0, sequentialFieldMinutes - plan.windowMinutes)
    const extra = Math.ceil(seconds / 60)
    return { ...m, placementSeconds, reviewSeconds, sequentialFieldMinutes, maxWholeSecondsPerPosition, fieldOverrunMinutes,
      name: (sites === 7 ? 'seven-' : 'twelve-') + m.layout, extra, minutes: plan.minutes + extra, packs: plan.packs }
  })
  if (!options.length) return null
  const ledger = siteLedger(shared, options, visit.twoPackCents, visit.packCents)
  const report = calculateFarmCosts(ledger)
  const service = report.results.find(row => row.name === 'service')
  if (!service || report.status !== 'complete') throw new Error('Expected complete marker comparison')
  const prices = options.map((m) => {
    const row = report.results.find(r => r.name === m.name)
    if (!row || row.attempts !== 5 || row.crewMinutes !== 5 * m.minutes) throw new Error('Expected five marked attempts')
    if (row.eachCents !== plan.eachCents) throw new Error('Marker work changed the aircraft price')
    return { ...m, seasonalCents: row.seasonalCents, firstSeasonCents: row.firstSeasonCents, total: m.minutes, label: m.outside ? 'Extended' : 'Field only',
      dollars: (row.seasonalCents / 100).toFixed(2), added: ((row.seasonalCents - plan.seasonalCents) / 100).toFixed(2) }
  })
  return { ledger, prices, service: (service.seasonalCents / 100).toFixed(2) }
}

export function markerCosts(shared: string, visit: ReturnType<typeof priceSiteVisits>, markers: readonly MarkerPlan[],
  perObservation: string, perPosition: string, outside: boolean, sites: 7 | 12 = 7) {
  const priced = priceMarkerLayouts(shared, visit, markers, perObservation, perPosition, outside, sites)
  if (!priced || !visit) return null
  const { ledger } = priced
  return { ...priced,
    filename: (sites === 12 ? 'markers-twelve-' : 'markers-') + perObservation + 's-' + perPosition + 's-' + (outside ? 'extended-' : '') + visit.filename,
    csv: 'data:text/csv;charset=utf-8,' + encodeURIComponent(ledger) }
}
