import { calculateFarmCosts } from './cost-ledger'
import seed from './demo-seed.json'

export const visits = [1, 2, 3, 4, 5, 6, 7]
const rows = seed.ledger.trimEnd().split(/\r?\n/).map(row => row.split(','))
const work = rows.findIndex(row => row[0] === 'work')
const attempts = rows.findIndex(row => row[0] === 'attempt')
const base = calculateFarmCosts(seed.ledger)
const single = base.results.find(item => item.name === 'one')!
const service = base.results.find(item => item.name === 'service')!
export const defaultPrices = [single.eachCents, single.sharedCents, service.serviceCents].map(n => (n / 100).toFixed(2))

function dollars(text: string) {
  if (!/^(0|[1-9]\d{0,4})(\.\d{1,2})?$/.test(text)) return null
  const [whole, fraction = ''] = text.split('.')
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
}

// Ten accepted maps in either case. A rejected map consumes an extra
// scheduled visit, with the same pack inventory and a fresh departure.
export function plotComparison(schedule: typeof seed.visit.cases[number], retry: boolean, quote: string) {
  if (!schedule.eligible || schedule.totalCents === null || schedule.marginSeconds < 0) return null
  const { attempts, withoutPacksCents, fixedCents } = seed.visit.ownership
  const work = attempts[retry ? 1 : 0]!
  const firstSeasonCents = withoutPacksCents + fixedCents + work.totalCents
  const service = dollars(quote)
  const difference = service === null ? null : service - firstSeasonCents
  const comparison = difference === null ? 'Enter a total USD price with up to two decimal places.'
    : difference === 0 ? 'Both options cost the same.'
      : (difference > 0 ? 'Owning costs $' : 'Service costs $') + (Math.abs(difference) / 100).toFixed(2) + ' less.'
  return { ...work, firstSeasonCents, comparison }
}

// Each visit has its own work and attempt IDs. Keep the retry and service
// crew time, splitting the contractor fee across the two parcels exactly once.
export function demoLedger(jobs: number, price: number, shared: number, fee: number) {
  if (!visits.includes(jobs)) throw new RangeError('Unknown demo workload')
  const options = rows.slice(0, work + 1).map(row => row[0] === 'one' || row[0] === 'two'
    ? [row[0], row[1], price, shared, ...row.slice(4)] : row)
  const parcels = rows.slice(work + 1, attempts)
  const attemptRows = rows.slice(attempts + 1)
  const serviceRows = attemptRows.filter(row => row[1] === 'service').length
  const repeat = (records: string[][], indexes: number[]) => Array.from({ length: jobs }, (_, i) => {
    let serviceSeen = 0
    return records.map((row) => {
      const serviceIdx = row[1] === 'service' ? serviceSeen++ : -1
      return row.map((field, index) => {
        if (indexes.includes(index)) return field + '-' + i
        if (index === 6 && serviceIdx >= 0 && serviceRows > 0) {
          const baseShare = Math.floor(fee / serviceRows)
          const extra = serviceIdx >= serviceRows - (fee % serviceRows) ? 1 : 0
          return String(baseShare + extra)
        }
        return field
      })
    })
  }).flat()
  return [...options, ...repeat(parcels, [0]), rows[attempts]!, ...repeat(attemptRows, [0, 2])].map(row => row.join(',')).join('\n')
}

export function priceSeasons(equipment: string, common: string, contractor: string) {
  const price = dollars(equipment), shared = dollars(common), fee = dollars(contractor)
  if (!price || shared === null || fee === null) return null
  return visits.map((jobs) => {
    const report = calculateFarmCosts(demoLedger(jobs, price, shared, fee))
    const limit = report.purchaseLimits.find(item => item.fleet === 'one' && item.reference === 'service')!
    return {
      hectares: report.requested / 10000, jobs, price, shared, fee, life: single.seasons,
      ceiling: limit.seasonalMaxEachCents, cashCeiling: limit.firstSeasonMaxEachCents,
      options: report.results.map(c => ({
        name: c.name, perHa: c.centsPerAcceptedUnit!, retries: c.retries, first: c.firstSeasonCents,
        // Compare exact totals in quarters of a cent before rounding display prices.
        total: c.purchaseCents + c.operatingCents * single.seasons,
      })),
    }
  })
}

// Only the shared X500 at list price changes. The other bids stay fixed.
type Stage = 'planned' | 'missed' | 'returned'

export function sharingLedger(stage: Stage, detailMm?: number, remap = false) {
  if (remap && detailMm === undefined) throw new Error('A complete remap requires a mapping detail')
  const lines = seed.sharedLedger.trimEnd().split(/\r?\n/)
  const index = lines.findIndex(line => line.startsWith('shared-x500-repeat,'))
  const trip = lines[index]?.split(',')
  if (!trip || trip[1] !== 'shared-x500' || trip[2] !== 'farm-4' || trip[3] !== 'accepted' || trip[4] !== '60')
    throw new Error('Expected a successful fourth-farm repeat')
  // Reprice four full attempts, including the rejected map. Keep travel
  // and supplies fixed when replacing a one-hour correction with a full survey.
  if (detailMm !== undefined) {
    const detail = seed.capacity.detail.find(row => row.detailMm === detailMm)
    if (!detail) throw new RangeError('Unknown mapping detail')
    const { minutes, packs, extraCents } = detail.lanes
    if (remap) trip[4] = String(Math.max(minutes, 120))
    const equipment = lines.findIndex(line => line.startsWith('shared-x500,'))
    const bid = lines[equipment]?.split(',')
    if (!bid || bid[1] !== '1' || packs < 2) throw new Error('Expected one shared aircraft with two packs')
    bid[2] = String(Number(bid[2]) + extraCents)
    lines[equipment] = bid.join(',')
    for (let farm = 1; farm <= 4; farm++) {
      const row = lines.findIndex(line => line.startsWith('shared-x500-' + farm + ','))
      const visit = lines[row]?.split(',')
      if (!visit || visit[1] !== 'shared-x500' || visit[2] !== 'farm-' + farm || visit[4] !== '120')
        throw new Error('Expected one full mapping visit per farm')
      visit[4] = String(Math.max(minutes, 120))
      lines[row] = visit.join(',')
    }
  }
  lines[index] = [...trip.slice(0, 3), stage === 'planned' ? 'accepted' : 'rejected', ...trip.slice(4)].join(',')
  if (stage === 'returned') lines.push(['last', ...trip.slice(1)].join(','))
  return lines.join('\n') + '\n'
}

export function sharingReport(stage: Stage, detailMm?: number) {
  return calculateFarmCosts(sharingLedger(stage, detailMm))
}
