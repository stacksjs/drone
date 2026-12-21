import { parseArgs } from 'node:util'
import { modeledPackSeconds, validMarkerTimes } from '../resources/functions/drone/agriculture/demo-site-costs'
import { sharedHomeSurvey } from './qualify-farm-optics'
import seed from '../resources/functions/drone/agriculture/demo-seed.json'
import { compareFarmListings, farmListing, farmParts, priceListedSurveys } from '../resources/functions/drone/agriculture/farm-sourcing'

async function read(url: string) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000), credentials: 'omit' })
  if (!response.ok) throw new Error(url + ' returned ' + response.status)
  return response.json()
}

const { values, tokens } = parseArgs({ args: process.argv.slice(2), tokens: true, strict: true, allowPositionals: false,
  options: { 'pack-seconds': { type: 'string', default: modeledPackSeconds },
    'mark-seconds': { type: 'string', default: '5' }, 'position-seconds': { type: 'string', default: '0' },
    'outside-markers': { type: 'boolean', default: false } } })
const marking = { plans: seed.markerPlans, observationSeconds: values['mark-seconds'],
  positionSeconds: values['position-seconds'], outside: values['outside-markers'] }
const packSeconds = values['pack-seconds']
const options = tokens.filter(token => token.kind === 'option')
if (new Set(options.map(option => option.name)).size !== options.length
  || !validMarkerTimes(marking.observationSeconds, marking.positionSeconds)
  || !/^(0|[1-9][0-9]{0,2})$/.test(packSeconds) || Number(packSeconds) > Number(modeledPackSeconds))
  throw new Error('Usage: bun scripts/check-farm-prices.ts [--pack-seconds 0..777] [--mark-seconds 1..300] [--position-seconds 0..3000] [--outside-markers]')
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
const report = compareFarmListings(listings, ledger)
const sharedHome = sharedHomeSurvey()
const seven = sharedHomeSurvey('seven-loaded')
const seeded = seed.capacity.seven
if (seven.photos !== seeded.photos || seven.sites !== seeded.sites || seven.packs !== seeded.packs
  || seven.minutes !== seeded.minutes || seven.longestSeconds !== seeded.longestSeconds)
  throw new Error('Recheck marker counts against the changed seven-site survey')
const surveyForecast = priceListedSurveys(report, seed.sharedLedger, [seed.capacity.split, seed.capacity.dense, sharedHome, seven], packSeconds, marking)
console.log(JSON.stringify({ checkedAt, ...report, surveyForecast, sharedHome, seven }, null, 2))
