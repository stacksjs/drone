import { createHash } from 'node:crypto'
import { compareAirframes, airframeByteLimit } from '../resources/functions/drone/agriculture/airframe-costs'
import { calculateFarmCosts } from '../resources/functions/drone/agriculture/cost-ledger'
import { readMissionFile } from '../resources/functions/drone/missions/files'
import { parseArgs } from 'node:util'
import { defaultPackCents, modeledPackSeconds, validMarkerTimes } from '../resources/functions/drone/agriculture/demo-site-costs'
import { sharedHomeSurvey } from './qualify-farm-optics'
import { stripMarkerPlans } from './qualify-strip-map'
import seed from '../resources/functions/drone/agriculture/demo-seed.json'
import inventory from '../examples/survey-packs.json'
import { fieldRecharge, priceFieldRecharge } from '../resources/functions/drone/agriculture/field-recharge'
import { compareFieldRepeat } from '../resources/functions/drone/agriculture/field-repeat'
import { compareFarmListings, farmListing, farmParts, priceListedSurveys } from '../resources/functions/drone/agriculture/farm-sourcing'

const maxVendorResponseBytes = 2 * 1024 * 1024

async function read(url: string) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000), credentials: 'omit' })
  if (!response.ok) throw new Error(url + ' returned ' + response.status)
  const declared = Number(response.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > maxVendorResponseBytes) {
    throw new Error(`${url} exceeded ${maxVendorResponseBytes} byte response limit`)
  }
  if (!response.body) return response.json()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxVendorResponseBytes) {
        await reader.cancel()
        throw new Error(`${url} exceeded ${maxVendorResponseBytes} byte response limit`)
      }
      chunks.push(value)
    }
  }
  finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(merged))
}

const { values, tokens } = parseArgs({ args: process.argv.slice(2), tokens: true, strict: true, allowPositionals: false,
  options: { airframes: { type: 'string' }, 'pack-cents': { type: 'string', default: String(defaultPackCents) },
    'pack-seconds': { type: 'string', default: modeledPackSeconds },
    'bay-walk-minutes': { type: 'string', default: '3' }, 'bay-stock': { type: 'string', default: '28' },
    'bay-window': { type: 'string', default: '545' },
    'repeat-flight': { type: 'string', default: '16' }, 'review-seconds': { type: 'string', default: '60' },
    'repeat-stock': { type: 'string', default: '25' }, 'repeat-window': { type: 'string', default: '545' },
    'mark-seconds': { type: 'string', default: '5' }, 'position-seconds': { type: 'string', default: '0' },
    'outside-markers': { type: 'boolean', default: false } } })
const marking = { plans: seed.markerPlans, observationSeconds: values['mark-seconds'],
  positionSeconds: values['position-seconds'], outside: values['outside-markers'] }
const packPrice = values['pack-cents']
const packSeconds = values['pack-seconds']
const bayInputs = [values['bay-walk-minutes'], values['bay-stock'], values['bay-window']]
const repeatInputs = [values['repeat-flight'], values['review-seconds'], values['repeat-stock'], values['repeat-window']]
if (repeatInputs.some(value => !/^(0|[1-9][0-9]{0,3})$/.test(value))
  || Number(values['repeat-flight']) < 1 || Number(values['repeat-flight']) > 24
  || Number(values['review-seconds']) < 1 || Number(values['review-seconds']) > 3600
  || Number(values['repeat-window']) > 1440)
  throw new Error('Expected --repeat-flight 1..24, --review-seconds 1..3600, --repeat-stock 0..9999 and --repeat-window 0..1440')
const options = tokens.filter(token => token.kind === 'option')
if (new Set(options.map(option => option.name)).size !== options.length
  || !/^[1-9][0-9]{0,5}$/.test(packPrice)
  || bayInputs.some(value => !/^(0|[1-9][0-9]{0,3})$/.test(value) || Number(value) > 1440)
  || values['bay-walk-minutes'] === '0' || Number(values['bay-stock']) > 28
  || !validMarkerTimes(marking.observationSeconds, marking.positionSeconds)
  || !/^(0|[1-9][0-9]{0,2})$/.test(packSeconds) || Number(packSeconds) > Number(modeledPackSeconds))
  throw new Error('Usage: bun scripts/check-farm-prices.ts [--airframes quotes.csv] [--pack-cents 1..999999] [--pack-seconds 0..777] [--mark-seconds 1..300] [--position-seconds 0..3000] [--outside-markers] [--bay-walk-minutes 1..1440] [--bay-stock 0..28] [--bay-window 0..1440]')
const packPriceSource = options.some(token => token.name === 'pack-cents') ? 'operator-input' : 'example-allowance'
const checkedAt = new Date().toISOString()
const products = new Map<string, unknown>()
const currencies = new Map<string, unknown>()
for (const host of new Set(Object.values(farmParts).map(part => part.host))) {
  const cart = await read('https://' + host + '/cart.js') as { currency?: unknown }
  currencies.set(host, cart.currency)
  for (const { url, host: seller } of Object.values(farmParts)) {
    if (seller === host && !products.has(url)) products.set(url, await read(url + '.js'))
  }
}
const listings = new Map((Object.keys(farmParts) as (keyof typeof farmParts)[]).map(key => {
  const { host, url } = farmParts[key]
  return [key, farmListing(key, currencies.get(host), products.get(url))]
}))
const ledger = await Bun.file('examples/farming-x500-costs.csv').text()
const report = compareFarmListings(listings, ledger, Number(packPrice))
const airframes = values.airframes === undefined ? undefined : compareAirframes(
  await readMissionFile(values.airframes, { maxBytes: airframeByteLimit, preserveBom: true }),
  calculateFarmCosts(ledger), createHash('sha256').update(ledger).digest('hex'), report,
)
const sharedHome = sharedHomeSurvey()
const seven = sharedHomeSurvey('seven-loaded')
const twelve = sharedHomeSurvey('twelve-loaded')
const twelvePlans = stripMarkerPlans('twelve-loaded')
const seeded = seed.capacity.seven
if (seven.photos !== seeded.photos || seven.sites !== seeded.sites || seven.packs !== seeded.packs
  || seven.minutes !== seeded.minutes || seven.longestSeconds !== seeded.longestSeconds)
  throw new Error('Recheck marker counts against the changed seven-site survey')
const surveyForecast = priceListedSurveys(report, seed.sharedLedger, [seed.capacity.split, seed.capacity.dense, sharedHome, seven, twelve],
  packSeconds, { ...marking, twelvePlans })
const { inputs } = surveyForecast
const rotation = fieldRecharge(seven, inventory, {
  legMinutes: Number(values['bay-walk-minutes']), chargedPacks: Number(values['bay-stock']), fieldMinutes: Number(values['bay-window']),
  moveMinutes: inputs.moveMinutes, travelMinutes: Number(inputs.travelMinutes), setupMinutes: Number(inputs.setupMinutes),
  processingMinutes: Number(inputs.processingMinutes), packSeconds: Number(packSeconds),
})
const rechargeForecast = { ...rotation, bands: surveyForecast.bands.map(bid => ({
  band: bid.band, source: bid.source,
  prices: bid.twoPackCents ? priceFieldRecharge(seed.sharedLedger, rotation, bid.twoPackCents, bid.packCents) : [],
})) }
const repeatForecast = compareFieldRepeat(twelve, {
  swapSeconds: inventory.swapSeconds, reviewSeconds: Number(values['review-seconds']), moveMinutes: inputs.moveMinutes,
  fieldMinutes: Number(values['repeat-window']), chargedPacks: Number(values['repeat-stock']), packSeconds: Number(packSeconds),
}, Number(values['repeat-flight']), seed.sharedLedger, Number(inputs.travelMinutes) + Number(inputs.setupMinutes) + Number(inputs.processingMinutes),
  surveyForecast.bands)
console.log(JSON.stringify({ checkedAt, packPriceSource, ...report, airframes, surveyForecast, rechargeForecast, repeatForecast, sharedHome, seven, twelve }, null, 2))
