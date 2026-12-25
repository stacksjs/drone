import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compareFarmCosts, farmCostsByteLimit } from '../../resources/functions/drone/agriculture/costs'

const input = readFileSync('examples/farming-costs.csv', 'utf8')
const incomplete = input.replace('repeat,one,east,accepted', 'repeat,one,east,unknown')

test('charge failed visits and crew time once, and keep capital outlay separate from seasonal cost', () => {
  const report = compareFarmCosts(input)
  expect(report).toMatchObject({ status: 'complete', requested: 100000, quantityUnit: 'm2', rateUnit: 'ha', workItems: 2, evidence: 'synthetic', currency: 'USD', growerAcceptanceVerified: false, physicalPerformanceVerified: false })
  expect(report.sourceSha256).toBe(createHash('sha256').update(input).digest('hex'))
  // 1100 / 4 + 50 fixed + 140 minutes at 24/hour + 20 travel + 5 supplies.
  expect(report.results[0]).toMatchObject({ accepted: 100000, rejected: 1, rejectedQuantity: 0, attempts: 3, retries: 1, laborCents: 5600, operatingCents: 13100, seasonalCents: 40600, firstSeasonCents: 123100, centsPerAcceptedUnit: 4060 })
  expect(report.results[1]).toMatchObject({ purchaseCents: 220000, seasonalCents: 67950, centsPerAcceptedUnit: 6795 })
  expect(report.results[2]).toMatchObject({ aircraft: 0, seasonalCents: 30800, centsPerAcceptedUnit: 3080 })
  expect(compareFarmCosts(input.replaceAll('\n', '\r\n')).results).toEqual(report.results)
})

test('missing acceptance never reduces expenses or inflates coverage', () => {
  const report = compareFarmCosts(incomplete)
  expect(report.status).toBe('partial')
  expect(report.results[0]).toMatchObject({ accepted: 60000, unresolved: 40000, seasonalCents: 40600, centsPerAcceptedUnit: 6767 })
  expect(compareFarmCosts(incomplete.replace('one,west,accepted', 'one,west,rejected')).results[0])
    .toMatchObject({ accepted: 0, unresolved: 40000, rejectedQuantity: 60000, centsPerAcceptedUnit: null, seasonalCents: 40600 })
})

test('fence quantities are metres and fractional crew and capital costs round only at the end', () => {
  const fence = input.replace('mapping,USD', 'fence,EUR').replace('west,60000', 'west,600').replace('east,40000', 'east,400')
  expect(compareFarmCosts(fence)).toMatchObject({ rateUnit: 'km', quantityUnit: 'm', requested: 1000, currency: 'EUR' })
  expect(compareFarmCosts(fence).results[0]!.centsPerAcceptedUnit).toBe(40600)
  const small = fence.replace('one,1,110000,0,4,5000,2400', 'one,1,1,1,3,0,2')
  // 2500 cents of operating supplies and travel plus 2/3 cent of capital and 4 2/3 cents of crew.
  expect(compareFarmCosts(small).results[0]).toMatchObject({ seasonalCents: 2505, centsPerAcceptedUnit: 2505, firstSeasonCents: 2507 })
})

test('refuse incomplete ledgers, duplicate work and charges, acceptance replay and unsafe amounts', () => {
  for (const bad of [
    input.replace('first,', 'second,'), input.replace('west,60000', 'east,60000'), input.replace('two,2', 'one,2'),
    input.replace('one,east,rejected', 'one,east,accepted'), input.replace('east,40000', 'east,0'),
    input.replace('repeat,one', 'repeat,other'), input.replace('third-east,service,east', 'third-east,service,south'),
    input.replace(/first,one,west.*\n/, ''), input.replace('accepted', 'verified'), input.replace('USD', 'JPY'),
    input.replace('110000', '-10'), input.replace('110000', '1e3'), input.replace('110000', '99999999999999'),
    input.replace('service,0,0', 'service,0,1'), input.replace('service,0,0,0,1,0,2400', 'service,0,0,0,1,0,0').replaceAll('15000', '0'),
    input.replace('synthetic', 'authenticated'), '\uFEFF' + input, 'a'.repeat(farmCostsByteLimit + 1),
  ]) expect(() => compareFarmCosts(bad)).toThrow()
})

test('Buddy emits a partial report with exit 2 and rejects malformed private data without echoing it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'farm-costs-'))
  try {
    const path = join(dir, 'private.csv')
    const run = () => spawnSync('./buddy', ['farming:costs', path], { encoding: 'utf8' })
    writeFileSync(path, incomplete)
    const partial = run()
    expect(partial.status).toBe(2)
    expect(JSON.parse(partial.stdout)).toEqual(compareFarmCosts(incomplete))
    expect(partial.stderr).toBe('')
    writeFileSync(path, input.replace('USD', 'private-farm-data'))
    const bad = run()
    expect(bad.status).toBe(1)
    expect(bad.stdout).toBe('')
    expect(bad.stderr).not.toContain('private-farm-data')
    expect(bad.stderr).not.toContain(path)
  }
  finally { rmSync(dir, { recursive: true, force: true }) }
}, 20000)

test('compare every fully accepted fleet against fully accepted manual or service work only', () => {
  const one = { fleet: 'one', reference: 'service', firstSeasonMaxEachCents: 17700, seasonalMaxEachCents: 70800, extraUpfrontCents: null, extraPerSeasonCents: null }
  const two = { fleet: 'two', reference: 'service', firstSeasonMaxEachCents: 8925, seasonalMaxEachCents: 35700, extraUpfrontCents: null, extraPerSeasonCents: null }
  expect(compareFarmCosts(input).purchaseLimits).toEqual([one, two])
  expect(compareFarmCosts(incomplete).purchaseLimits).toEqual([two])
  expect(compareFarmCosts(input.replace('service,east,accepted', 'service,east,rejected')).purchaseLimits).toEqual([])
  expect(compareFarmCosts(readFileSync('examples/farming-fence-costs.csv', 'utf8')).purchaseLimits).toEqual([])
  const manual = input.replace('two,2,110000,0,4', 'walk,0,0,0,1').replaceAll(',two,', ',walk,')
  expect(compareFarmCosts(manual).purchaseLimits).toEqual([
    { ...one, reference: 'walk', firstSeasonMaxEachCents: null, seasonalMaxEachCents: null, extraUpfrontCents: null, extraPerSeasonCents: null }, one,
  ])
})

test('floor per-aircraft prices after shared gear, different useful lives and fractional labor', () => {
  const ledger = `farm-costs-v1,forecast,fence,EUR
option,aircraft,eachCents,sharedCents,seasons,fixedCents,hourlyCents
pair,2,500,100,4,0,1
walk,0,0,101,3,0,1
work,quantity
lane,100
attempt,option,work,outcome,crewMinutes,travelCents,serviceCents,otherCents
a,pair,lane,accepted,1,0,0,0
b,walk,lane,accepted,60,0,0,0
`
  // First year leaves 1 + 59/60 cents for two aircraft. Annual parity
  // allows (101/3 + 59/60) * 4 - 100 = 38.6 cents for the entire pair.
  expect(compareFarmCosts(ledger).purchaseLimits).toEqual([
    { fleet: 'pair', reference: 'walk', firstSeasonMaxEachCents: 0, seasonalMaxEachCents: 19, extraUpfrontCents: null, extraPerSeasonCents: null },
  ])
  // The pair at 19 cents each has 0.6 cents left across both aircraft.
  expect(compareFarmCosts(ledger.replace('500,100', '19,100')).purchaseLimits[0])
    .toMatchObject({ extraUpfrontCents: 0, extraPerSeasonCents: 0 })
  expect(compareFarmCosts(ledger.replace('500,100', '16,99')).purchaseLimits[0])
    .toMatchObject({ extraUpfrontCents: 7, extraPerSeasonCents: 1 })
  expect(compareFarmCosts(ledger.replace('500,100', '500,103')).purchaseLimits[0])
    .toMatchObject({ firstSeasonMaxEachCents: null, seasonalMaxEachCents: 17 })
})

test('four farms sharing one aircraft lose the forecast advantage with another trip or missing coverage', () => {
  const forecast = readFileSync('examples/farming-shared-costs.csv', 'utf8')
  const report = compareFarmCosts(forecast)
  expect(report).toMatchObject({ evidence: 'forecast', requested: 400000, growerAcceptanceVerified: false, physicalPerformanceVerified: false })
  expect(report.results.map(row => [row.name, row.firstSeasonCents, row.seasonalCents])).toEqual([
    ['shared-s500', 177736, 79234],
    ['shared-x500', 179639, 79710],
    ['dealer-x500', 203639, 85710],
    ['independent', 610856, 211139],
    ['service', 83200, 83200],
  ])
  expect(report.purchaseLimits[1]).toMatchObject({ fleet: 'shared-x500', firstSeasonMaxEachCents: 36800, seasonalMaxEachCents: 147200 })
  const retry = 'shared-x500-repeat,shared-x500,farm-4,accepted'
  const missed = forecast.replace(retry, retry.replace('accepted', 'rejected'))
  const partial = compareFarmCosts(missed)
  expect(partial.results[1]?.rejectedQuantity).toBe(100000)
  expect(partial.purchaseLimits.some(limit => limit.fleet === 'shared-x500')).toBe(false)
  const extra = compareFarmCosts(missed + 'last,shared-x500,farm-4,accepted,60,1500,0,300\n')
  expect(extra.results[1]?.seasonalCents).toBe(83910)
  expect(extra.purchaseLimits[1]?.seasonalMaxEachCents).toBe(130400)
})

test('X500 sourcing changes only capital and retains the same four-farm service comparison', () => {
  const source = readFileSync('examples/farming-x500-costs.csv', 'utf8')
  const forecast = compareFarmCosts(source)
  const original = compareFarmCosts(readFileSync('examples/farming-shared-costs.csv', 'utf8'))
  expect(forecast).toMatchObject({ evidence: 'forecast', requested: 400000, growerAcceptanceVerified: false, physicalPerformanceVerified: false })
  const complete = [37999 + 19799 + 4399 + 5899, 37999 + 22799 + 4399 + 5899, 37999 + 24099 + 1999 + 4399 + 5899, 37999 + 24099 + 1999 + 5899 + 6999]
  const loose = 13500 + 4 * 1999 + 859 + 2 * 1159
  const allowance = 37999 - loose
  expect(allowance).toBe(13326)
  // Hypothetical USD quote for four ESCs and incidentals, plus one hour of assembly.
  complete.push(loose + 11000 + 2400 + 22799 + 4399 + 5899)
  expect(forecast.results.map(row => row.name)).toEqual(['split-mini', 'split-aluminum', 'split-plastic', 'single-plastic', 'frame-example', 'dealer-x500', 'service'])
  expect(forecast.results.slice(5)).toEqual([original.results[2]!, original.results[4]!])
  for (const [i, price] of complete.entries()) {
    const row = forecast.results[i]!
    const capital = price + 55339 + 6000 + 11000
    expect(row).toMatchObject({ aircraft: 1, seasons: 4, accepted: 400000, crewMinutes: 540, attempts: 5, retries: 1, travelCents: 7500 })
    expect(row.purchaseCents).toBe(capital)
    expect(row.firstSeasonCents).toBe(capital + 46400)
    expect(forecast.purchaseLimits[i]).toMatchObject({ fleet: row.name, reference: 'service', seasonalMaxEachCents: 147200 })
  }
  expect(forecast.results[0]).toMatchObject({ purchaseCents: 140435, seasonalCents: 81509 })
  expect(forecast.purchaseLimits[0]).toMatchObject({ extraUpfrontCents: 6765, extraPerSeasonCents: 1691 })
  expect(forecast.results[4]).toMatchObject({ purchaseCents: 143509, seasonalCents: 82277 })
  expect(forecast.purchaseLimits[4]).toMatchObject({ extraUpfrontCents: 3691 })
  const frameCost = (extras: number) => compareFarmCosts(source.replace('143509,0,4', (143509 - 11000 + extras) + ',0,4')).results[4]!.purchaseCents
  expect(frameCost(allowance - 2400)).toBe(forecast.results[1]!.purchaseCents)
  expect(frameCost(allowance - 2400 + 1)).toBe(forecast.results[1]!.purchaseCents + 1)
  const installed = (cost: number) => compareFarmCosts(source.replace('140435,0,4', '140435,' + cost + ',4'))
  expect(installed(3000).results[0]!.seasonalCents).toBe(forecast.results[1]!.seasonalCents)
  expect(installed(6765).purchaseLimits[0]).toMatchObject({ extraUpfrontCents: 0, extraPerSeasonCents: 0 })
  // One cent above the ceiling is invisible in rounded seasonal totals.
  expect(installed(6766).results[0]!.seasonalCents).toBe(83200)
  expect(installed(6766).purchaseLimits[0]).toMatchObject({ extraUpfrontCents: null, extraPerSeasonCents: null })
  const withDelivery = compareFarmCosts(source.replace('143435,0,4', '143435,3800,4'))
  expect(forecast.results[1]!.seasonalCents).toBeLessThan(83200)
  expect(withDelivery.results[1]!.seasonalCents).toBeGreaterThan(83200)
})
