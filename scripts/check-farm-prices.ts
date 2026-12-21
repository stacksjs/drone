import { sharedHomeSurvey } from './qualify-farm-optics'
import seed from '../resources/functions/drone/agriculture/demo-seed.json'
import { compareFarmListings, farmListing, farmParts, priceListedSurveys } from '../resources/functions/drone/agriculture/farm-sourcing'

async function read(url: string) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000), credentials: 'omit' })
  if (!response.ok) throw new Error(url + ' returned ' + response.status)
  return response.json()
}

const args = process.argv.slice(2)
if (args.length && (args.length !== 2 || args[0] !== '--pack-seconds'))
  throw new Error('Usage: bun scripts/check-farm-prices.ts [--pack-seconds 0..777]')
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
const surveyForecast = priceListedSurveys(report, seed.sharedLedger, [seed.capacity.split, seed.capacity.dense, sharedHome, seven], args[1])
console.log(JSON.stringify({ checkedAt, ...report, surveyForecast, sharedHome, seven }, null, 2))
