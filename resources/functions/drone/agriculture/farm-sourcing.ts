import { calculateFarmCosts } from './cost-ledger'

// Pin both the storefront option and the manufacturer's part identity.
// NewBeeDrone records the latter in the barcode, not the store SKU.
const direct = 'holybro.com'
const dealer = 'hobbygoat.com'
const parts = 'newbeedrone.com'
function part(host: string, handle: string, id: number, sku: string, title: string, barcode?: string) {
  return { host, handle, id, sku, title, barcode, url: 'https://' + host + '/products/' + handle }
}
const arf = 'Almost-Ready-to-Fly (ARF) Kit'
export const farmParts = {
  kit433: part(direct, 'px4-development-kit-x500-v2', 43018371530941, '30188', 'Pixhawk 6C / M10 / 433 MHz'),
  kit915: part(direct, 'px4-development-kit-x500-v2', 43018371563709, '30189', 'Pixhawk 6C / M10 / 915 MHz'),
  dealer433: part(dealer, 'holybro-px4-development-kit-x500-v2', 42933220245557, 'X500 V2-Pixhawk 6C-433MHz-M10', 'Pixhawk 6C / 433MHz / M10'),
  dealer915: part(dealer, 'holybro-px4-development-kit-x500-v2', 42933220278325, 'X500 V2-Pixhawk 6C-915MHz-M10', 'Pixhawk 6C / 915MHz / M10'),
  directArf: part(direct, 'x500-v2-kits', 42541212041405, '30125', arf),
  arf: part(parts, 'holybro-x500-v2-kits', 41459695583315, '06AF03', arf, '30125'),
  aluminum: part(direct, 'pixhawk-6c', 42420293533885, '11055+15010', 'Aluminum / PM02'),
  mini: part(direct, 'pixhawk-6c-mini', 44511517343933, '11088+15010', 'Pixhawk 6C Mini Model-A (revision) / PM02 V3'),
  plastic: part(parts, 'holybro-pixhawk-6c-flight-controller', 52192452444528, '16AC05', 'plastic case', '11054'),
  pm02: part(parts, 'holybro-pm02-v3-power-module-12s', 41966384939091, '03AD04', 'Default Title', '15010'),
  gps: part(direct, 'm10-gps', 42991226192061, '12040', 'IST8310 / Standard (10-pin)'),
  localGps: part(parts, 'holybro-m10-gps', 41205699608659, '01AJ01', 'Standard', '12040'),
  radio433: part(direct, 'sik-telemetry-radio-v3', 41562952270013, '17012', '100mW 433MHz'),
  radio915: part(direct, 'sik-telemetry-radio-v3', 41562952302781, '17013', '100mW 915MHz'),
  local433: part(parts, 'holybro-sik-telemetry-radio-v3', 40507564097619, '04AJ09', '100mW 433MHz', '17012'),
  local915: part(parts, 'holybro-sik-telemetry-radio-v3', 40507564130387, '15AL05', '100mW 915MHz', '17013'),
}

type Part = keyof typeof farmParts

function object(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid product record')
  return value as Record<string, unknown>
}

export function farmListing(key: Part, currency: unknown, product: unknown) {
  const spec = farmParts[key]
  const { handle, variants } = object(product)
  if (currency !== 'USD' || handle !== spec.handle || !Array.isArray(variants)) throw new TypeError('Unexpected storefront for ' + key)
  const matches = variants.map(object).filter(v => v.id === spec.id)
  const item = matches[0]
  if (matches.length !== 1 || !item || item.sku !== spec.sku || item.title !== spec.title
    || (spec.barcode && item.barcode !== spec.barcode) || typeof item.available !== 'boolean'
    || typeof item.price !== 'number' || !Number.isSafeInteger(item.price) || item.price <= 0 || item.price > 10000000)
    throw new TypeError('Review changed listing for ' + key)
  return { key, url: spec.url + '?variant=' + spec.id, sku: spec.sku, barcode: spec.barcode, available: item.available, cents: item.price }
}

export function compareFarmListings(listings: Map<Part, ReturnType<typeof farmListing>>, ledger: string) {
  const forecast = calculateFarmCosts(ledger)
  const limit = forecast.purchaseLimits.find(row => row.fleet === 'split-aluminum' && row.reference === 'service')
  const plan = forecast.results.find(row => row.name === 'split-aluminum')
  if (forecast.currency !== 'USD' || forecast.evidence !== 'forecast' || forecast.task !== 'mapping'
    || !plan || plan.aircraft !== 1 || !limit || limit.seasonalMaxEachCents === null || limit.firstSeasonMaxEachCents === null)
    throw new TypeError('Expected the X500 service comparison')
  const ceiling = limit.seasonalMaxEachCents
  const cashCeiling = limit.firstSeasonMaxEachCents
  const firstAccessoriesCents = 55339
  const repeatAccessoriesCents = firstAccessoriesCents + 6000 + 11000
  const options = ([433, 915] as const).flatMap(band => {
    function option(name: string, ...keys: Part[]) {
      const items = keys.map(key => {
        const item = listings.get(key)
        if (!item || item.key !== key) throw new TypeError('Missing price for ' + key)
        return item
      })
      const coreCents = items.reduce((sum, item) => sum + item.cents, 0)
      const unavailable = items.filter(item => !item.available).map(item => item.key)
      const repeatCents = coreCents + repeatAccessoriesCents
      return {
        name, band, keys, coreCents, unavailable,
        estimate: unavailable.length ? null : {
          firstCents: coreCents + firstAccessoriesCents, repeatCents,
          firstSeasonMarginCents: cashCeiling - repeatCents, marginCents: ceiling - repeatCents,
        },
      }
    }
    return [
      option('direct-kit', `kit${band}`),
      option('dealer-x500', `dealer${band}`),
      option('direct-aluminum', 'directArf', 'aluminum', 'gps', `radio${band}`),
      option('split-aluminum', 'arf', 'aluminum', 'gps', `radio${band}`),
      option('split-mini', 'arf', 'mini', 'gps', `radio${band}`),
      option('split-plastic', 'arf', 'plastic', 'pm02', 'gps', `radio${band}`),
      option('single-plastic', 'arf', 'plastic', 'pm02', 'localGps', `local${band}`),
    ]
  })
  return { currency: 'USD', firstAccessoriesCents, repeatAccessoriesCents, seasons: plan.seasons,
    firstSeasonMaxEachCents: cashCeiling, seasonalMaxEachCents: ceiling,
    reference: 'split-aluminum vs service', evidence: 'forecast', deliveredCostVerified: false, hardwareVerified: false,
    listings: [...listings.values()], options }
}
