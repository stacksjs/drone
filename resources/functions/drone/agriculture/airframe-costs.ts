import { createHash } from 'node:crypto'
import { type calculateFarmCosts, operatingSixtieths } from './cost-ledger'
import type { compareFarmListings } from './farm-sourcing'

export const airframeByteLimit = 2048
const columns = 'option,repeatCents,freightCents,taxDutyCents,mountCents,assemblyMinutes,extraMinutesPerAttempt'
type Ledger = ReturnType<typeof calculateFarmCosts>

function invalid(): never { throw new TypeError('Check the two matched airframe quotes, current prices and ledger digest') }

function cents(value: bigint): number {
  if (value < 0n) return -cents(-value) || 0
  const rounded = Number((value + 30n) / 60n)
  if (!Number.isSafeInteger(rounded)) invalid()
  return rounded
}

export function compareAirframes(text: string, ledger: Ledger, sourceSha256: string, live?: ReturnType<typeof compareFarmListings>) {
  const baseline = ledger.results.find(row => row.name === 'split-aluminum')
  const service = ledger.results.find(row => row.name === 'service')
  if (ledger.evidence !== 'forecast' || ledger.currency !== 'USD' || ledger.task !== 'mapping'
    || !baseline || baseline.aircraft !== 1 || baseline.sharedCents || baseline.accepted !== ledger.requested
    || !service || service.aircraft || service.purchaseCents || service.accepted !== ledger.requested
    || text.length > airframeByteLimit || /[^\x20-\x7E\r\n]/.test(text)) invalid()
  const rows = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  const header = /^farm-airframes-v1,USD,(433|915),([a-f0-9]{64})$/.exec(rows[0]!)
  if (rows.length !== 4 || !header || header[2] !== sourceSha256 || rows[1] !== columns) invalid()
  const band = Number(header[1])
  const { seasons, hourlyCents } = baseline
  const annualAttempts = baseline.attempts
  const annualOperating = operatingSixtieths(baseline)
  const attempts = annualAttempts * seasons
  const rate = BigInt(hourlyCents)
  const years = BigInt(seasons)
  const serviceTotal = operatingSixtieths(service) * years
  function quote(line: string, names: string[]) {
    const [option, ...values] = line.split(',')
    if (!option || !names.includes(option) || values.length !== 6) invalid()
    const amounts = values.map((raw, i) => {
      if (!/^(0|[1-9][0-9]{0,8})$/.test(raw) || Number(raw) > (i < 4 ? 99999999 : 1440)) invalid()
      return Number(raw)
    })
    const [repeatCents, freightCents, taxDutyCents, mountCents, assemblyMinutes, extraMinutesPerAttempt] = amounts as [number, number, number, number, number, number]
    if (!repeatCents || (live && live.options.find(o => o.name === option && o.band === band)?.estimate?.repeatCents !== repeatCents)) invalid()
    const installed = BigInt(repeatCents + freightCents + taxDutyCents + mountCents) * 60n + rate * BigInt(assemblyMinutes)
    const perSeason = annualOperating + rate * BigInt(extraMinutesPerAttempt * annualAttempts)
    const total = installed + perSeason * years
    return { total, report: {
      option, repeatCents, freightCents, taxDutyCents, mountCents, assemblyMinutes, extraMinutesPerAttempt,
      installedCents: cents(installed), recurringExtraCents: cents(rate * BigInt(extraMinutesPerAttempt * attempts)),
      firstSeasonCents: cents(installed + perSeason), lifetimeCents: cents(total), savingsVsServiceCents: cents(serviceTotal - total),
    } }
  }
  const x500 = quote(rows[2]!, ['split-aluminum', 'direct-aluminum'])
  const s500 = quote(rows[3]!, ['s500-aluminum'])
  const savings = x500.total - s500.total
  return {
    worksheetSha256: createHash('sha256').update(text).digest('hex'), band, seasons, attempts, hourlyCents,
    listingPricesChecked: !!live, deliveredCostVerified: false, hardwareVerified: false,
    x500: x500.report, s500: s500.report, serviceLifetimeCents: cents(serviceTotal),
    s500SavingsCents: cents(savings), lowerCostAirframe: savings > 0n ? 's500' : savings < 0n ? 'x500' : null,
    extraWholeMinutesPerAttempt: savings < 0n || !hourlyCents ? null : Number(savings / (rate * BigInt(attempts))),
  }
}
