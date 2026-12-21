import { calculateFarmCosts } from './cost-ledger'

// The shared X500 seed includes two packs. Every additional pack is bought
// once and replenished between visits. A failed map consumes a full visit.
export function siteLedger(shared: string, plans: { name: string, packs: number, minutes: number }[], twoPackCents = 133239) {
  if (!Number.isSafeInteger(twoPackCents) || twoPackCents <= 0) throw new RangeError('Invalid two-pack price')
  return shared.trimEnd().split(/\r?\n/).flatMap((line) => {
    const fields = line.split(',')
    const [key, option] = fields
    if (key === 'shared-x500') {
      if (option !== '1' || fields[2] !== '133239') throw new Error('Unexpected shared X500 bid')
      return plans.map(({ name, packs }) => {
        if (!Number.isSafeInteger(packs) || packs < 2) throw new RangeError('Expected at least two packs')
        return [name, option, twoPackCents + (packs - 2) * 6000, ...fields.slice(3)].join(',')
      })
    }
    if (option === 'shared-x500') {
      return plans.map(({ name, minutes }) =>
        [key!.replace('shared-x500', name), name, fields[2], fields[3], minutes, ...fields.slice(5)].join(','))
    }
    // Keep the service and workload. Other aircraft have no corresponding schedule.
    return fields.length === 2 || ['farm-costs-v1', 'option', 'attempt', 'service'].includes(key!) || option === 'service' ? [line] : []
  }).join('\n') + '\n'
}

type SiteLayout = { sites: number, packs: number, minutes: number }

function fieldMinutes(layout: SiteLayout, move: number) {
  return layout.minutes + (layout.sites - 1) * move
}

// Paid crew minutes can overlap. Only the survey, swaps and moves use this net window.
export function siteShortfalls(layouts: readonly SiteLayout[], move: number, windowMinutes: string, charged: string) {
  if (!Number.isSafeInteger(move) || move < 0 || move > 1440
    || !/^(0|[1-9][0-9]{0,3})$/.test(windowMinutes) || Number(windowMinutes) > 1440
    || !/^(0|[1-9][0-9]{0,3})$/.test(charged)) return null
  return layouts.map((layout) => {
    const minutes = fieldMinutes(layout, move)
    return {
      sites: layout.sites, minutes, packs: layout.packs,
      extraMinutes: Math.max(0, minutes - Number(windowMinutes)),
      extraPacks: Math.max(0, layout.packs - Number(charged)),
    }
  })
}

export function priceSiteLayouts(shared: string, layouts: readonly SiteLayout[],
  move: number, travel: string, setup: string, processing: string, windowMinutes: string, charged: string, twoPackCents?: number) {
  const gaps = siteShortfalls(layouts, move, windowMinutes, charged)
  if (!gaps) return null
  const inputs = [travel, setup, processing]
  if (!inputs.every(value => /^(0|[1-9][0-9]{0,3})$/.test(value) && Number(value) <= 1440)) return null
  const extra = inputs.reduce((sum, value) => sum + Number(value), 0)
  // Filter before building the ledger so excluded bids cannot enter the CSV or ranking.
  const plans = gaps.filter(gap => !gap.extraMinutes && !gap.extraPacks).map(gap => ({
    name: 'sites-' + gap.sites, sites: gap.sites, packs: gap.packs, minutes: gap.minutes + extra,
  }))
  if (!plans.length) return null
  const ledger = siteLedger(shared, plans, twoPackCents)
  const report = calculateFarmCosts(ledger)
  const prices = plans.map((plan) => {
    const row = report.results.find(item => item.name === plan.name)
    if (!row || report.status !== 'complete' || row.attempts !== 5 || row.crewMinutes !== 5 * plan.minutes)
      throw new Error('Expected five complete X500 visits per layout')
    return { ...row, sites: plan.sites, packs: plan.packs, minutes: plan.minutes, dollars: (row.seasonalCents / 100).toFixed(2) }
  })
  return { ledger, plans, prices }
}

export function priceSiteVisits(shared: string, layouts: [SiteLayout, SiteLayout],
  move: number, travel: string, setup: string, processing: string, windowMinutes: string, charged: string) {
  const visit = priceSiteLayouts(shared, layouts, move, travel, setup, processing, windowMinutes, charged)
  if (!visit) return null
  const { ledger, plans, prices } = visit
  const [first, second] = prices
  if (!first) throw new Error('Expected a priced layout')
  const comparison = !second ? 'Only the ' + first.sites + '-site layout fits the time and pack limits.'
    : first.seasonalCents === second.seasonalCents ? 'Both layouts cost the same.'
    : (first.seasonalCents < second.seasonalCents ? first : second).sites + ' sites cost less.'
  return {
    prices, comparison, ledger, plans,
    filename: ['forecast-x500', move, travel, setup, processing, windowMinutes + 'min', charged + 'packs'].join('-') + '.csv',
    csv: 'data:text/csv;charset=utf-8,' + encodeURIComponent(ledger),
  }
}
