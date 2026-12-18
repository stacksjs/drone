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

// Each visit has its own work and attempt IDs. Keep the retry and service
// crew time, splitting the contractor fee across the two parcels exactly once.
export function demoLedger(jobs: number, price: number, shared: number, fee: number) {
  if (!visits.includes(jobs)) throw new RangeError('Unknown demo workload')
  const options = rows.slice(0, work + 1).map(row => row[0] === 'one' || row[0] === 'two'
    ? [row[0], row[1], price, shared, ...row.slice(4)] : row)
  const parcels = rows.slice(work + 1, attempts)
  const attemptRows = rows.slice(attempts + 1)
  const repeat = (records: string[][], indexes: number[]) => Array.from({ length: jobs }, (_, i) =>
    records.map(row => row.map((field, index) => {
      if (indexes.includes(index)) return field + '-' + i
      if (index === 6 && row[1] === 'service') return row[2] === 'west' ? Math.floor(fee / 2) : Math.ceil(fee / 2)
      return field
    }))).flat()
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
export function sharingReport(stage: 'planned' | 'missed' | 'returned') {
  if (stage === 'planned') return calculateFarmCosts(seed.sharedLedger)
  const lines = seed.sharedLedger.trimEnd().split(/\r?\n/)
  const index = lines.findIndex(line => line.startsWith('shared-x500-repeat,'))
  const trip = lines[index]?.split(',')
  if (!trip || trip[1] !== 'shared-x500' || trip[2] !== 'farm-4' || trip[3] !== 'accepted')
    throw new Error('Expected a successful fourth-farm repeat')
  lines[index] = [...trip.slice(0, 3), 'rejected', ...trip.slice(4)].join(',')
  if (stage === 'returned') lines.push(['last', ...trip.slice(1)].join(','))
  return calculateFarmCosts(lines.join('\n') + '\n')
}
