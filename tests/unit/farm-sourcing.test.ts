import { compareAirframes } from '../../resources/functions/drone/agriculture/airframe-costs'
import { compareFarmCosts } from '../../resources/functions/drone/agriculture/costs'
import { sharedHomeSurvey } from '../../scripts/qualify-farm-optics'
import { compareFieldRepeat } from '../../resources/functions/drone/agriculture/field-repeat'
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import seed from '../../resources/functions/drone/agriculture/demo-seed.json'
import { compareFarmListings, farmListing, farmParts, priceListedSurveys } from '../../resources/functions/drone/agriculture/farm-sourcing'

const ledger = readFileSync('examples/farming-x500-costs.csv', 'utf8')
const arf = { id: 41459695583315, sku: '06AF03', barcode: '30125', title: 'Almost-Ready-to-Fly (ARF) Kit', price: 37999, available: true }
const frame = { id: 41459716063315, sku: '06AF02', barcode: '30120', title: 'Frame Kit Only', price: 15399, available: true }
const product = { handle: 'holybro-x500-v2-kits', variants: [frame, arf] }

test('only price the exact propulsion kit in USD, never the cheaper bare frame', () => {
  expect(farmListing('arf', 'USD', product)).toMatchObject({ cents: 37999, available: true })
  for (const change of [{ sku: frame.sku }, { barcode: frame.barcode }, { title: frame.title }, { price: 0 },
    { price: '37999' }, { price: 99.5 }, { available: 'false' }]) {
    expect(() => farmListing('arf', 'USD', { ...product, variants: [frame, { ...arf, ...change }] })).toThrow()
  }
  for (const variants of [[frame], [arf, arf], []])
    expect(() => farmListing('arf', 'USD', { ...product, variants })).toThrow()
  expect(() => farmListing('arf', 'EUR', product)).toThrow()
  expect(() => farmListing('arf', 'USD', { ...product, handle: 'other' })).toThrow()
})

function offers() {
  const cents = {
    s500Kit433: 54900, s500Kit915: 54900, s500Arf: 25900,
    kit433: 60900, kit915: 60900, dealer433: 84900, dealer915: 84900, arf: 37999, directArf: 32900,
    aluminum: 22799, mini: 19799, plastic: 24099, pm02: 1999, gps: 4399, localGps: 5899,
    radio433: 5899, radio915: 5899, local433: 6999, local915: 6999,
  }
  return new Map((Object.keys(cents) as (keyof typeof farmParts)[]).map(key => {
    const spec = farmParts[key]
    const available = !['kit433', 'kit915', 's500Kit433', 's500Kit915', 'directArf'].includes(key)
    return [key, farmListing(key, 'USD', { handle: spec.handle, variants: [{ ...spec, price: cents[key], available }] })]
  }))
}

test('reproduce the four-farm budget with one power module and independent radio stock', () => {
  const inputs = offers()
  inputs.get('radio915')!.available = false
  const { options, seasonalMaxEachCents } = compareFarmListings(inputs, ledger)
  const pick = (name: string, band = 433) => options.find(o => o.band === band && o.name === name)!
  expect(seasonalMaxEachCents).toBe(147200)
  expect(pick('direct-kit')).toMatchObject({ coreCents: 60900, estimate: null, unavailable: ['kit433'] })
  expect(pick('split-aluminum').estimate).toEqual({ firstCents: 126435, repeatCents: 143435, firstSeasonMarginCents: -106635, marginCents: 3765 })
  expect(pick('split-plastic').estimate?.marginCents).toBe(466)
  expect(pick('split-mini').coreCents).toBe(68096)
  expect(pick('dealer-x500').estimate?.marginCents).toBe(-10039)
  expect(pick('split-aluminum', 915)).toMatchObject({ estimate: null, unavailable: ['radio915'] })
  expect(pick('single-plastic', 915).estimate?.marginCents).toBe(-2134)
})

test('a price rise can erase the advantage, and missing prices must never count as zero', () => {
  const inputs = offers()
  inputs.get('arf')!.cents += 3766
  expect(compareFarmListings(inputs, ledger).options.find(o => o.name === 'split-aluminum')?.estimate?.marginCents).toBe(-1)
  expect(() => compareFarmListings(inputs, ledger.replace('USD', 'EUR'))).toThrow()
  inputs.delete('pm02')
  expect(() => compareFarmListings(inputs, ledger)).toThrow()
})

test('S500 comparison requires propulsion, the same radio and the same full-size controller', () => {
  const inputs = offers()
  const spec = farmParts.s500Arf
  const bare = { ...spec, id: 42724497391805, sku: '510074', title: 'Frame Kit / N/A / N/A', price: 9900, available: true }
  expect(() => farmListing('s500Arf', 'USD', { handle: spec.handle, variants: [bare] })).toThrow()
  inputs.get('radio915')!.available = false
  inputs.get('s500Kit915')!.available = true
  const { options, airframeComparisons } = compareFarmListings(inputs, ledger)
  expect(options.find(o => o.name === 's500-kit' && o.band === 433)?.estimate).toBeNull()
  expect(options.find(o => o.name === 's500-kit' && o.band === 915)?.coreCents).toBe(54900)
  expect(options.find(o => o.name === 's500-aluminum' && o.band === 433)?.estimate)
    .toEqual({ firstCents: 114336, repeatCents: 131336, firstSeasonMarginCents: -94536, marginCents: 15864 })
  expect(airframeComparisons[0]).toMatchObject({ band: 433, x500: 'split-aluminum', s500SavingsCents: 12099,
    attempts: 20, hourlyCents: 2400, extraWholeMinutesPerAttempt: 15 })
  expect(airframeComparisons[1]).toMatchObject({ band: 915, s500SavingsCents: null, extraWholeMinutesPerAttempt: null })
})

test('compare only available ARFs, retaining cent precision at the extra crew time cutoff', () => {
  const inputs = offers()
  const compare = (csv = ledger) => compareFarmListings(inputs, csv).airframeComparisons[0]!
  inputs.get('directArf')!.available = true
  expect(compare()).toMatchObject({ x500: 'direct-aluminum', s500SavingsCents: 7000, extraWholeMinutesPerAttempt: 8 })
  inputs.get('s500Arf')!.cents = 26500
  expect(compare().extraWholeMinutesPerAttempt).toBe(8)
  inputs.get('s500Arf')!.cents++
  expect(compare().extraWholeMinutesPerAttempt).toBe(7)
  expect(compare(ledger.replace('143435,0,4,15000,2400', '143435,0,4,15000,0')).extraWholeMinutesPerAttempt).toBeNull()
  inputs.get('s500Arf')!.cents = 32901
  expect(compare()).toMatchObject({ s500SavingsCents: -1, extraWholeMinutesPerAttempt: null })
  inputs.get('s500Arf')!.available = false
  expect(compare().s500SavingsCents).toBeNull()
})

test('reprice the 10 ha schedules with listed two-pack hardware, one inventory and five full visits', () => {
  const inputs = offers()
  const { split, dense } = seed.capacity
  const compare = (shared = seed.sharedLedger) => priceListedSurveys(compareFarmListings(inputs, ledger), shared, [split, dense])
  inputs.get('radio915')!.available = false
  const report = compare()
  expect(report).toMatchObject({ serviceSeasonalCents: 83200, simulationPassed: false, physicalPerformanceVerified: false })
  expect(report.bands[0]).toMatchObject({ band: 433, source: 'split-aluminum', twoPackCents: 143435 })
  expect(report.bands[0]!.layouts).toMatchObject([
    { sites: 16, packs: 32, longestSeconds: 737, crewMinutesPerVisit: 632, attempts: 5, purchaseCents: 323435, firstSeasonCents: 474635, seasonalPremiumCents: 148859 },
    { sites: 30, packs: 30, longestSeconds: 742, crewMinutesPerVisit: 645, attempts: 5, purchaseCents: 311435, firstSeasonCents: 465235, seasonalPremiumCents: 148459 },
  ])
  expect(report.bands[1]).toEqual({ band: 915, source: null, layouts: [], markerScenarios: [] })
  inputs.get('directArf')!.available = true
  expect(compare().bands[0]!.layouts[1]!.firstSeasonCents).toBe(465235 - 5099)
  expect(() => compare(seed.sharedLedger.replace('USD', 'EUR'))).toThrow()
})

test('shared launch sites cover both halves independently and charge one swap across the seam', () => {
  const shared = sharedHomeSurvey()
  expect(shared).toMatchObject({ evidence: 'synthetic', physicalFlightEnabled: false, withinTwoHours: false,
    sites: 6, packs: 24, photos: 480, airborneSeconds: 17388, swapsSeconds: 23 * 180, minutes: 359 })
  expect(shared.combinedImageLimit).toBe(54)
  expect(shared.simulatorBlockers).toContain('combined-image-budget')
  expect(shared.nominalGsdM).toBeLessThan(0.125)
  expect(shared.blockNorthM * shared.blockEastM * 2 * shared.sites).toBeCloseTo(100000)
  expect(shared.halves.map(h => [h.headingDeg, h.west, h.east])).toEqual([[-90, -125, 0], [90, 0, 125]])
  for (const half of shared.halves) {
    expect(half).toMatchObject({ samples: 4096, edgeSamples: 128, photos: 40 })
    expect(half).toMatchObject({ missed: 0, singleView: 0, edgeMissed: 0, edgeSingleView: 0 })
    expect(half.simulatorBlockers).toContain('camera')
    expect(half.flights).toHaveLength(2)
    for (const flight of half.flights) expect(flight.marginAboveReserveWh).toBeGreaterThan(3.53)
  }
  const bids = priceListedSurveys(compareFarmListings(offers(), ledger), seed.sharedLedger,
    [seed.capacity.split, seed.capacity.dense, shared])
  expect(bids.bands[0]!.layouts[2]).toMatchObject({ sites: 6, packs: 24, crewMinutesPerVisit: 474,
    attempts: 5, purchaseCents: 275435, firstSeasonCents: 395035, seasonalPremiumCents: 105259 })
})

test('loaded pack limits filter both radio offers before ranking and retain shortfalls for unavailable routes', () => {
  const { split, dense, sharedHome } = seed.capacity
  const report = compareFarmListings(offers(), ledger)
  const price = (seconds: string) => priceListedSurveys(report, seed.sharedLedger, [split, dense, sharedHome], seconds)
  expect(price('720').limits.map(row => row.extraSeconds)).toEqual([17, 22, 5])
  for (const band of price('720').bands) expect(band.layouts).toEqual([])
  for (const band of price('737').bands) expect(band.layouts.map(row => row.sites)).toEqual([16, 6])
  expect(() => price('778')).toThrow()
})

test('repartition both halves under the same 12 minute energy limit before costing the seven centres', () => {
  const six = sharedHomeSurvey('six-loaded')
  const seven = sharedHomeSurvey('seven-loaded')
  expect(six).toMatchObject({ sites: 6, packs: 48, minutes: 675, photos: 480, longestSeconds: 683 })
  expect(seven).toMatchObject({ sites: 7, packs: 28, minutes: 414, photos: 560, longestSeconds: 713,
    airborneSeconds: 19964, swapsSeconds: 4860 })
  for (const survey of [six, seven]) {
    expect(survey.power).toEqual({ availableWh: 74, reservePercent: 30, hoverW: 259 })
    expect(survey.usableSeconds).toBe(720)
    expect(survey.physicalFlightEnabled).toBe(false)
    expect(survey.withinTwoHours).toBe(false)
    expect(survey.blockNorthM * survey.blockEastM * 2 * survey.sites).toBeCloseTo(100000)
    expect(survey.simulatorBlockers).toContain('combined-image-budget')
    expect(survey.simulatorBlockers).toContain('camera')
    for (const half of survey.halves) {
      expect(half).toMatchObject({ samples: 4096, edgeSamples: 128, missed: 0, singleView: 0, edgeMissed: 0, edgeSingleView: 0 })
      expect(half.flights.map(f => f.seconds)).toEqual(survey.sites === 6 ? [683, 652, 652, 683] : [713, 713])
      for (const flight of half.flights) expect(flight.marginAboveReserveWh).toBeGreaterThan(0)
    }
  }
  const report = priceListedSurveys(compareFarmListings(offers(), ledger), seed.sharedLedger, [six, seven], '720')
  for (const band of report.bands)
    expect(band.layouts).toMatchObject([{ sites: 7, packs: 28, crewMinutesPerVisit: 532, seasonalCents: 206059 }])
})

test('separate marker labour from aircraft repricing, route fit and permission for off-field targets', () => {
  const inputs = offers()
  const compare = (positionSeconds: string, outside = false, pack = '720') =>
    priceListedSurveys(compareFarmListings(inputs, ledger), seed.sharedLedger, [seed.capacity.seven], pack,
      { plans: seed.markerPlans, observationSeconds: '5', positionSeconds, outside })
  expect(() => compare('3001')).toThrow()
  expect(compare('0', true, '712').bands.every(row => !row.markerScenarios.length)).toBe(true)
  const fieldOnly = compare('0').bands[0]!
  expect(fieldOnly.markerScenarios).toHaveLength(1)
  expect(fieldOnly.markerScenarios[0]).toMatchObject({ layout: 'inside', lostM2: 350, reviewSeconds: 28870,
    purchaseCents: 299435, seasonalCents: 302459, addedSeasonalCents: 96400, fieldOverrunMinutes: 0 })
  expect(compare('11', true).bands[0]!.markerScenarios.map(row => row.fieldOverrunMinutes)).toEqual([0, 0])
  expect(compare('12', true).bands[0]!.markerScenarios.map(row => row.fieldOverrunMinutes)).toEqual([9, 5])
  const full = compare('60', true)
  for (const band of full.bands) {
    expect(band.markerScenarios).toMatchObject([
      { layout: 'inside', maxWholeSecondsPerPosition: 11, crewMinutesPerVisit: 1622, sequentialFieldMinutes: 1040,
        fieldOverrunMinutes: 495, seasonalCents: 424059, firstSeasonCents: 648635, seasonalPremiumCents: 340859 },
      { layout: 'extended', outside: 136, maxWholeSecondsPerPosition: 11, crewMinutesPerVisit: 1503,
        fieldOverrunMinutes: 475, seasonalCents: 400259, addedSeasonalCents: 194200 },
    ])
  }
  inputs.get('radio915')!.available = false
  inputs.get('arf')!.cents += 4000
  const changed = compare('60', true)
  expect(changed.bands[1]!.markerScenarios).toEqual([])
  expect(changed.bands[0]!.markerScenarios[0]).toMatchObject({ purchaseCents: 303435, firstSeasonCents: 652635,
    seasonalCents: 425059, addedSeasonalCents: 218000 })
})

import inventory from '../../examples/survey-packs.json'
import { fieldRecharge, priceFieldRecharge } from '../../resources/functions/drone/agriculture/field-recharge'

const stationLimits = { legMinutes: 3, moveMinutes: 3, travelMinutes: 40, setupMinutes: 15, processingMinutes: 45,
  fieldMinutes: 545, chargedPacks: 28, packSeconds: 720 }

test('a stationary bay only receives packs back at the entrance and all four must be ready before departure', () => {
  const seven = sharedHomeSurvey('seven-loaded')
  const forecast = fieldRecharge(seven, inventory, stationLimits)
  expect(forecast.minimumStock).toBe(22)
  expect(forecast.physicalFlightEnabled).toBe(false)
  expect(forecast.simulatorBlockers).toEqual(seven.simulatorBlockers)
  const ready = new Map<number, number>()
  const spent = new Set<number>()
  let bayFree = 0, time = 0, recharges = 0, flights = 0
  for (const stop of forecast.minimumTimeline!) {
    expect(stop.departSeconds).toBe(time + stop.waitSeconds)
    expect(stop.sorties).toHaveLength(4)
    time = stop.departSeconds + 180
    for (const flight of stop.sorties) {
      expect(flight.pack).toBeLessThanOrEqual(22)
      expect(spent.has(flight.pack)).toBe(false)
      expect(ready.get(flight.pack) ?? 0).toBeLessThanOrEqual(stop.departSeconds)
      spent.add(flight.pack)
      if (flights++) time += 180
      expect(flight.startSeconds).toBe(time)
      time += 713
      expect(flight.landedSeconds).toBe(time)
    }
    time += 180
    expect(stop.returnSeconds).toBe(time)
    for (const charge of stop.charges) {
      expect(spent.delete(charge.pack)).toBe(true)
      expect(charge.startSeconds).toBe(Math.max(time + 900, bayFree))
      bayFree = charge.startSeconds + 3600
      expect(charge.readySeconds).toBe(bayFree)
      ready.set(charge.pack, bayFree)
      recharges++
    }
  }
  expect(flights).toBe(28)
  expect(recharges).toBe(6)
  expect(time).toBe(28 * 713 + 27 * 180 + 14 * 180 + 2840)
  expect(forecast.alternatives.find(row => row.stock === 21)).toMatchObject({ extraMinutes: 19, fits: false })
  expect(forecast.alternatives.find(row => row.stock === 22)).toMatchObject({ waitSeconds: 2840, fieldMinutes: 504 })
})

test('five trips charge full independent labour, with a separate pre-visit sensitivity for every inventory', () => {
  const forecast = fieldRecharge(sharedHomeSurvey('seven-loaded'), inventory, stationLimits)
  const prices = priceFieldRecharge(seed.sharedLedger, forecast, 143435)
  expect(prices.map(row => row.stock)).toEqual([22, 23, 24, 25, 26, 27, 28])
  for (const price of prices) {
    const row = forecast.alternatives.find(item => item.stock === price.stock)!
    const cost = 143435 + 6000 * (price.stock - 2)
    const payroll = (row.fieldMinutes + 100 + (price.stock < 28 ? row.fieldMinutes + 55 : 0)) * 40 * 5
    expect(price.purchaseCents).toBe(cost)
    expect(price.firstSeasonCents).toBe(cost + payroll + 15000 + 5 * 1500 + 4 * 500 + 300)
    expect(price.withPreVisitLabour.seasonalCents - price.seasonalCents).toBe((60 * row.stock + 15) * 40 * 5)
  }
  expect(prices[1]).toMatchObject({ supervisorCents: 102200, seasonalCents: 305559, withPreVisitLabour: { seasonalCents: 584559 } })
  expect(prices.at(-1)).toMatchObject({ supervisorCents: 0, seasonalCents: 207259, withPreVisitLabour: { seasonalCents: 546259 } })
})

test('limit checks exclude an entire rotation even when only one second, pack or minute is missing', () => {
  const seven = sharedHomeSurvey('seven-loaded')
  const limits = { ...stationLimits, chargedPacks: 22, packSeconds: 713, fieldMinutes: 504 }
  expect(fieldRecharge(seven, inventory, limits).minimumStock).toBe(22)
  for (const change of [{ chargedPacks: 21 }, { packSeconds: 712 }, { fieldMinutes: 503 }, { legMinutes: 5 }]) {
    const plan = fieldRecharge(seven, inventory, { ...limits, ...change })
    expect(plan.minimumTimeline).toBeNull()
    expect(priceFieldRecharge(seed.sharedLedger, plan, 143435)).toEqual([])
  }
  expect(() => fieldRecharge(seven, inventory, { ...limits, moveMinutes: NaN })).toThrow()
  expect(() => fieldRecharge(seven, { ...inventory, swapSeconds: 179 }, limits)).toThrow()
  expect(() => fieldRecharge(seven, { ...inventory, supervisedRecharge: null }, limits)).toThrow()
  expect(() => fieldRecharge(sharedHomeSurvey(), inventory, limits)).toThrow()
})

test('the 480-image plan uses its own marker workload and a separate endurance gate', () => {
  const report = compareFarmListings(offers(), ledger)
  const forecast = (packSeconds: string, outside: boolean) => priceListedSurveys(report, seed.sharedLedger,
    [seed.capacity.seven, seed.capacity.twelve], packSeconds, { plans: seed.markerPlans,
      twelvePlans: seed.twelveMarkerPlans, observationSeconds: '5', positionSeconds: '60', outside })
  expect(forecast('696', true).bands.every(band => !band.layouts.length && !band.markerScenarios.length)).toBe(true)
  for (const band of forecast('697', false).bands) {
    expect(band.layouts).toMatchObject([{ sites: 12, packs: 24, crewMinutesPerVisit: 481, seasonalCents: 189859 }])
    expect(band.markerScenarios).toMatchObject([{ sites: 12, observations: 4770, positions: 608, fieldOverrunMinutes: 444 }])
  }
  expect(forecast('720', true).bands[0]!.markerScenarios.map(m => [m.sites, m.observations, m.fieldOverrunMinutes]))
    .toEqual([[7, 5774, 495], [7, 4592, 475], [12, 4770, 444], [12, 3936, 424]])
})

test('one battery quote covers included packs, launch layouts, markers, spare and recharge stock', () => {
  const inputs = offers()
  for (const invalid of [0, -1, 0.1, 1000000, NaN, Infinity])
    expect(() => compareFarmListings(inputs, ledger, invalid)).toThrow()
  const seven = sharedHomeSurvey('seven-loaded'), twelve = sharedHomeSurvey('twelve-loaded')
  const rotation = fieldRecharge(seven, inventory, stationLimits)
  const limits = { swapSeconds: 180, reviewSeconds: 60, moveMinutes: 3, fieldMinutes: 545, chargedPacks: 25, packSeconds: 720 }
  for (const packCents of [4500, 6000, 7501]) {
    const report = compareFarmListings(inputs, ledger, packCents)
    expect(report.airframeComparisons).toEqual(compareFarmListings(inputs, ledger).airframeComparisons)
    const bid = report.options.find(option => option.name === 'split-aluminum')!.estimate!
    expect(bid.firstCents).toBe(120435 + packCents)
    const base = 131435
    expect(bid.repeatCents).toBe(base + 2 * packCents)
    const forecast = priceListedSurveys(report, seed.sharedLedger, [seven, twelve], '720', {
      plans: seed.markerPlans, twelvePlans: seed.twelveMarkerPlans, observationSeconds: '5', positionSeconds: '60', outside: true,
    })
    expect(forecast.serviceSeasonalCents).toBe(83200)
    const band = forecast.bands[0]!
    expect(band.layouts.map(row => row.purchaseCents)).toEqual([base + 28 * packCents, base + 24 * packCents])
    expect(band.markerScenarios.map(row => row.purchaseCents)).toEqual([28, 28, 24, 24].map(n => base + n * packCents))
    const prices = priceFieldRecharge(seed.sharedLedger, rotation, band.twoPackCents!, band.packCents)
    expect(prices[0]!.stock).toBe(22)
    for (const row of prices) expect(row.purchaseCents).toBe(base + row.stock * packCents)
    const repeat = compareFieldRepeat(twelve, limits, 16, seed.sharedLedger, 100, forecast.bands)
    expect(repeat.offers[0]!.prices.map(row => row.purchaseCents)).toEqual([base + 24 * packCents, base + 25 * packCents])
  }
})

const worksheet = readFileSync('examples/farming-airframes.csv', 'utf8')
function installed(text = worksheet, csv = ledger) {
  const report = compareFarmCosts(csv, undefined, text)
  if (!('airframes' in report) || !report.airframes) throw new Error('Missing airframe comparison')
  return report.airframes
}

test('count the mount once and the extra field labour on every attempt including retries', () => {
  expect(installed()).toMatchObject({
    seasons: 4, attempts: 20, hourlyCents: 2400, band: 915, serviceLifetimeCents: 332800,
    x500: { installedCents: 148335, recurringExtraCents: 0, firstSeasonCents: 194735, lifetimeCents: 333935, savingsVsServiceCents: -1135 },
    s500: { installedCents: 142636, recurringExtraCents: 6400, firstSeasonCents: 190636, lifetimeCents: 334636, savingsVsServiceCents: -1836 },
    extraWholeMinutesPerAttempt: null, s500SavingsCents: -701, lowerCostAirframe: 'x500',
    listingPricesChecked: false, hardwareVerified: false, deliveredCostVerified: false,
  })
  expect(installed(worksheet.replace('120,8', '120,7'))).toMatchObject({ lowerCostAirframe: 's500', s500SavingsCents: 99, extraWholeMinutesPerAttempt: 0 })
  const tie = worksheet.replace('4000,120', '3299,120')
  expect(installed(tie)).toMatchObject({ lowerCostAirframe: null, s500SavingsCents: 0, extraWholeMinutesPerAttempt: 0 })
  expect(installed(tie.replace('2500,0,0,60,0', '2500,800,0,60,1'))).toMatchObject({ s500SavingsCents: 1600, extraWholeMinutesPerAttempt: 2 })
  expect(installed(worksheet.replaceAll('\n', '\r\n')).x500).toEqual(installed().x500)
})

test('withhold changed or incomplete worksheets and unavailable or repriced live stock', () => {
  const report = compareFarmCosts(ledger)
  const inputs = offers()
  const check = (text: string) => compareAirframes(text, report, report.sourceSha256, compareFarmListings(inputs, ledger))
  expect(check(worksheet)).toEqual({ ...installed(), listingPricesChecked: true })
  for (const bad of ['USD', '915', 'split-aluminum', 's500-aluminum', '143435', '2500', '120,8'])
    expect(() => installed(worksheet.replace(bad, ''))).toThrow()
  for (const bad of ['-1', '1.5', '014', '1441', '8,8', '8\n\n'])
    expect(() => installed(worksheet.replace('120,8', '120,' + bad))).toThrow()
  expect(() => installed(worksheet.replace('split-aluminum', 'split-mini'))).toThrow()
  expect(() => installed(worksheet, ledger.replace('143435', '143436'))).toThrow()
  expect(() => check(worksheet.replace('split-aluminum', 'direct-aluminum'))).toThrow()
  inputs.get('radio915')!.available = false
  expect(() => check(worksheet)).toThrow()
  expect(check(worksheet.replace('915', '433')).band).toBe(433)
  inputs.get('s500Arf')!.cents++
  expect(() => check(worksheet.replace('915', '433'))).toThrow()
})
