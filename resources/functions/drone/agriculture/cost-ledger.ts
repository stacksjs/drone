export const farmCostsByteLimit = 512 * 1024
const optionsHeader = 'option,aircraft,eachCents,sharedCents,seasons,fixedCents,hourlyCents'
const workHeader = 'work,quantity'
const attemptHeader = 'attempt,option,work,outcome,crewMinutes,travelCents,serviceCents,otherCents'

function invalid(): never { throw new TypeError('Invalid seasonal farm ledger') }
function id(value: string | undefined) {
  if (!value || !/^[a-z][a-z0-9-]{0,47}$/.test(value)) invalid()
  return value
}
function count(value: string | undefined, max = 100000000, min = 0) {
  if (!value || !/^(0|[1-9][0-9]{0,8})$/.test(value) || Number(value) > max || Number(value) < min) invalid()
  return Number(value)
}
// All costs enter as integer cents. Delay rounding even across crew minutes,
// capital lives and the conversion from square metres to accepted hectares.
function cents(numerator: bigint, denominator: bigint) {
  const result = (2n * numerator + denominator) / (2n * denominator)
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) invalid()
  return Number(result)
}

function option(fields: string[]) {
  if (fields.length !== 7) invalid()
  const aircraft = count(fields[1], 1000), eachCents = count(fields[2]), sharedCents = count(fields[3])
  const seasons = count(fields[4], 50, 1), fixedCents = count(fields[5]), hourlyCents = count(fields[6], 1000000)
  if ((aircraft === 0) !== (eachCents === 0)) invalid()
  const purchaseCents = aircraft * eachCents + sharedCents
  if (!purchaseCents && seasons !== 1) invalid()
  return {
    name: id(fields[0]), aircraft, eachCents, sharedCents, seasons, purchaseCents, fixedCents, hourlyCents,
    crewMinutes: 0, travelCents: 0, serviceCents: 0, otherCents: 0, attempts: 0, rejected: 0, unknown: 0,
    outcomes: new Map<string, string>(),
  }
}

// Preserve fractional crew hours through comparisons across the equipment life.
type OperatingInputs = Pick<ReturnType<typeof option>, 'fixedCents' | 'travelCents' | 'serviceCents' | 'otherCents' | 'crewMinutes' | 'hourlyCents'>

export function operatingSixtieths(row: OperatingInputs) {
  return 60n * BigInt(row.fixedCents + row.travelCents + row.serviceCents + row.otherCents)
    + BigInt(row.hourlyCents) * BigInt(row.crewMinutes)
}

// Monetary numerators use sixtieths of a cent to preserve fractional crew hours.
type Budget = { name: string, aircraft: number, life: bigint, operating: bigint, capital: bigint, shared: bigint }

function priceLimit(available: bigint, divisor: bigint) {
  // Floor the exact limit. Rounding to the nearest cent can overspend the budget.
  if (available < 0n) return null
  const amount = available / divisor
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) invalid()
  return Number(amount)
}

function purchaseLimits(complete: Budget[]) {
  const alternatives = complete.filter(item => !item.aircraft)
  return complete.filter(item => item.aircraft).flatMap(fleet => alternatives.map(reference => {
    const savings = reference.operating - fleet.operating
    const divisor = 60n * BigInt(fleet.aircraft)
    const available = savings * fleet.life * reference.life + reference.capital * fleet.life
    // These are alternative uses of the same fleet-wide savings. Deduct all
    // quoted capital before rounding, including shared costs exactly once.
    const remaining = available - fleet.capital * reference.life
    return {
      fleet: fleet.name, reference: reference.name,
      firstSeasonMaxEachCents: priceLimit(savings + reference.capital - fleet.shared, divisor),
      seasonalMaxEachCents: priceLimit(available - fleet.shared * reference.life, divisor * reference.life),
      extraUpfrontCents: priceLimit(remaining, 60n * reference.life),
      extraPerSeasonCents: priceLimit(remaining, 60n * reference.life * fleet.life),
    }
  }))
}

/** Compare one season of identical declared work, including failed attempts. */
export function calculateFarmCosts(text: string) {
  return analyzeFarmCosts(text).report
}

export function analyzeFarmCosts(text: string) {
  if (typeof text !== 'string' || text.length > farmCostsByteLimit || /[^\x20-\x7E\r\n]/.test(text)) invalid()
  const rows = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  const meta = rows[0]!.split(',')
  const [, evidence, task, currency] = meta
  if (rows.length > 10000 || meta.length !== 4 || meta[0] !== 'farm-costs-v1'
    || (evidence !== 'synthetic' && evidence !== 'forecast' && evidence !== 'operator-reported')
    || !task || !['mapping', 'irrigation', 'pest', 'harvest', 'herd', 'fence'].includes(task)
    || !currency || !['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF'].includes(currency)
    || rows[1] !== optionsHeader) invalid()
  const workStart = rows.indexOf(workHeader), attemptStart = rows.indexOf(attemptHeader)
  if (workStart < 4 || workStart > 34 || attemptStart <= workStart + 1) invalid()
  const options = new Map<string, ReturnType<typeof option>>()
  for (const row of rows.slice(2, workStart)) {
    const item = option(row.split(','))
    if (options.has(item.name)) invalid()
    options.set(item.name, item)
  }
  const work = new Map<string, number>()
  let requested = 0
  for (const row of rows.slice(workStart + 1, attemptStart)) {
    const fields = row.split(','), key = id(fields[0]), size = count(fields[1], 100000000, 1)
    if (fields.length !== 2 || work.has(key)) invalid()
    work.set(key, size)
    requested += size
  }
  const attempts = new Map<string, { option: string, outcome: string, crewMinutes: number, travelCents: number, serviceCents: number, otherCents: number }>()
  for (const row of rows.slice(attemptStart + 1)) {
    const fields = row.split(','), attempt = id(fields[0]), item = options.get(id(fields[1])), key = id(fields[2]), outcome = fields[3]
    if (fields.length !== 8 || attempts.has(attempt) || !item || !work.has(key) || item.outcomes.get(key) === 'accepted'
      || (outcome !== 'accepted' && outcome !== 'rejected' && outcome !== 'unknown')) invalid()
    const crewMinutes = count(fields[4], 100000), travelCents = count(fields[5]), serviceCents = count(fields[6]), otherCents = count(fields[7])
    attempts.set(attempt, { option: item.name, outcome, crewMinutes, travelCents, serviceCents, otherCents })
    item.outcomes.set(key, outcome)
    item.attempts++
    if (outcome === 'rejected') item.rejected++
    if (outcome === 'unknown') item.unknown++
    item.crewMinutes += crewMinutes
    item.travelCents += travelCents
    item.serviceCents += serviceCents
    item.otherCents += otherCents
  }
  const scale = task === 'fence' ? 1000 : 10000
  const complete: Budget[] = []
  const results = Array.from(options.values(), ({ outcomes, ...entry }) => {
    // Missing rows must never silently erase a failed visit or its expense.
    if (outcomes.size !== work.size) invalid()
    let accepted = 0, unresolved = 0
    for (const [key, size] of work) {
      if (outcomes.get(key) === 'accepted') accepted += size
      if (outcomes.get(key) === 'unknown') unresolved += size
    }
    const labor = BigInt(entry.crewMinutes) * BigInt(entry.hourlyCents)
    const operating = operatingSixtieths(entry)
    const capital = BigInt(entry.purchaseCents) * 60n
    const life = BigInt(entry.seasons)
    const seasonal = capital + operating * life
    if (!seasonal) invalid()
    if (accepted === requested) complete.push({
      name: entry.name, aircraft: entry.aircraft, life, operating, capital, shared: 60n * BigInt(entry.sharedCents),
    })
    return {
      ...entry, retries: entry.attempts - work.size, accepted, unresolved, rejectedQuantity: requested - accepted - unresolved,
      laborCents: cents(labor, 60n), operatingCents: cents(operating, 60n),
      firstSeasonCents: cents(capital + operating, 60n), seasonalCents: cents(seasonal, 60n * life),
      centsPerAcceptedUnit: accepted ? cents(seasonal * BigInt(scale), 60n * life * BigInt(accepted)) : null,
    }
  })
  const report = {
    version: 1, kind: 'seasonal-farm-costs', evidence, task, currency,
    workItems: work.size, requested,
    quantityUnit: task === 'fence' ? 'm' : 'm2', rateUnit: task === 'fence' ? 'km' : 'ha',
    status: results.every(item => item.accepted === requested) ? 'complete' : 'partial', results,
    purchaseLimits: purchaseLimits(complete),
    growerAcceptanceVerified: false, physicalPerformanceVerified: false,
  }
  return { report, attempts, work }
}
