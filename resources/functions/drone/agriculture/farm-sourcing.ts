import { calculateFarmCosts } from './cost-ledger'
import { checkPackPrice, defaultPackCents, type MarkerPlan, modeledPackSeconds, priceMarkerLayouts, priceSiteLayouts, siteShortfalls, validMarkerTimes } from './demo-site-costs'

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
  s500Kit433: part(direct, 's500-v2-development-kit', 43018359799997, '30184', 'Pixhawk 6C / M10 / 433MHz (Commonly used in Europe)'),
  s500Kit915: part(direct, 's500-v2-development-kit', 43018359832765, '30185', 'Pixhawk 6C / M10 / 915MHz (Commonly used in the Americas)'),
  s500Arf: part(direct, 's500-v2-kit', 42675892191421, '30062', 'ARF (Almost-Ready-to-Fly) Kit / BLHeli S ESC 20A / 2216 KV920 Motor'),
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

export function compareFarmListings(listings: Map<Part, ReturnType<typeof farmListing>>, ledger: string, packCents = defaultPackCents) {
  checkPackPrice(packCents)
  const forecast = calculateFarmCosts(ledger)
  const limit = forecast.purchaseLimits.find(row => row.fleet === 'split-aluminum' && row.reference === 'service')
  const plan = forecast.results.find(row => row.name === 'split-aluminum')
  if (forecast.currency !== 'USD' || forecast.evidence !== 'forecast' || forecast.task !== 'mapping'
    || !plan || plan.aircraft !== 1 || !limit || limit.seasonalMaxEachCents === null || limit.firstSeasonMaxEachCents === null)
    throw new TypeError('Expected the X500 service comparison')
  const ceiling = limit.seasonalMaxEachCents
  const cashCeiling = limit.firstSeasonMaxEachCents
  const firstAccessoriesCents = 49339 + packCents
  const repeatAccessoriesCents = firstAccessoriesCents + packCents + 11000
  const bands = ([433, 915] as const).map(band => {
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
    const directX500 = option('direct-aluminum', 'directArf', 'aluminum', 'gps', `radio${band}`)
    const splitX500 = option('split-aluminum', 'arf', 'aluminum', 'gps', `radio${band}`)
    const s500 = option('s500-aluminum', 's500Arf', 'aluminum', 'gps', `radio${band}`)
    // Hold the controller, module, GPS and regional radio constant. Boxed
    // kits do not guarantee that same electronics configuration.
    const x500 = [directX500, splitX500].filter(row => row.estimate).sort((a, b) => a.coreCents - b.coreCents)[0]
    const saving = x500 && s500.estimate ? x500.coreCents - s500.coreCents : null
    const attempts = plan.seasons * plan.attempts
    const comparison = {
      band, x500: x500?.name ?? null, s500: s500.name, s500SavingsCents: saving,
      attempts, hourlyCents: plan.hourlyCents,
      // Charge the same extra time on every attempt, including retries.
      extraWholeMinutesPerAttempt: saving !== null && saving >= 0 && plan.hourlyCents > 0
        ? Math.floor(saving * 60 / (attempts * plan.hourlyCents)) : null,
    }
    const options = [
      option('direct-kit', `kit${band}`),
      option('dealer-x500', `dealer${band}`),
      directX500, splitX500,
      option('split-mini', 'arf', 'mini', 'gps', `radio${band}`),
      option('split-plastic', 'arf', 'plastic', 'pm02', 'gps', `radio${band}`),
      option('single-plastic', 'arf', 'plastic', 'pm02', 'localGps', `local${band}`),
      option('s500-kit', `s500Kit${band}`), s500,
    ]
    return { options, comparison }
  })
  return { currency: 'USD', packCents, firstAccessoriesCents, repeatAccessoriesCents, seasons: plan.seasons,
    firstSeasonMaxEachCents: cashCeiling, seasonalMaxEachCents: ceiling,
    reference: 'split-aluminum vs service', evidence: 'forecast', deliveredCostVerified: false, hardwareVerified: false,
    listings: [...listings.values()], options: bands.flatMap(row => row.options), airframeComparisons: bands.map(row => row.comparison) }
}

// Keep the demo's visit constraints and rejected attempt when refreshing the aircraft price.
export function priceListedSurveys(report: ReturnType<typeof compareFarmListings>, shared: string,
  layouts: Parameters<typeof priceSiteLayouts>[1], packSeconds = modeledPackSeconds,
  marking?: { plans: readonly MarkerPlan[], twelvePlans?: readonly MarkerPlan[], observationSeconds: string, positionSeconds: string, outside: boolean }) {
  if (marking && !validMarkerTimes(marking.observationSeconds, marking.positionSeconds))
    throw new RangeError('Invalid marker times')
  const baseline = calculateFarmCosts(shared)
  const service = baseline.results.find(row => row.name === 'service')
  if (baseline.currency !== 'USD' || baseline.evidence !== 'forecast' || baseline.task !== 'mapping'
    || baseline.workItems !== 4 || baseline.requested !== 400000 || !service || service.aircraft !== 0)
    throw new TypeError('Expected the shared mapping forecast')
  const inputs = { moveMinutes: 3, travelMinutes: '40', setupMinutes: '15', processingMinutes: '45',
    fieldMinutes: '545', chargedPacks: '32', packSeconds }
  const limits = siteShortfalls(layouts, inputs.moveMinutes, inputs.fieldMinutes, inputs.chargedPacks, packSeconds)
  if (!limits) throw new RangeError('Expected 0 to 777 whole usable seconds per pack and fixed flight durations')
  const bands = report.airframeComparisons.map(({ band, x500 }) => {
    const bid = report.options.find(row => row.band === band && row.name === x500)
    if (!bid?.estimate) return { band, source: null, layouts: [], markerScenarios: [] }
    const twoPackCents = bid.estimate.repeatCents
    const visit = priceSiteLayouts(shared, layouts, inputs.moveMinutes, inputs.travelMinutes, inputs.setupMinutes,
      inputs.processingMinutes, inputs.fieldMinutes, inputs.chargedPacks, twoPackCents, inputs.packSeconds, report.packCents)
    const markerScenarios = ([7, 12] as const).flatMap(sites => {
      const plans = sites === 7 ? marking?.plans : marking?.twelvePlans
      const base = visit?.prices.find(row => row.sites === sites)
      if (!marking || !plans || !base) return []
      const marked = priceMarkerLayouts(shared, visit, plans, marking.observationSeconds, marking.positionSeconds, marking.outside, sites)
      return marked?.prices.map((row) => {
        const { placementSeconds, reviewSeconds, sequentialFieldMinutes, maxWholeSecondsPerPosition, fieldOverrunMinutes } = row
        return {
          sites: base.sites, layout: row.layout, positions: row.positions, outside: row.outside, observations: row.observations,
          lostM2: row.lostM2, placementSeconds, reviewSeconds,
          sequentialFieldMinutes, maxWholeSecondsPerPosition, fieldOverrunMinutes,
          crewMinutesPerVisit: row.total, addedMinutesPerVisit: row.extra, purchaseCents: base.eachCents,
          firstSeasonCents: row.firstSeasonCents, seasonalCents: row.seasonalCents,
          addedSeasonalCents: row.seasonalCents - base.seasonalCents, seasonalPremiumCents: row.seasonalCents - service.seasonalCents,
        }
      }) ?? []
    })
    return { band, source: x500, twoPackCents, packCents: report.packCents, markerScenarios, layouts: visit?.prices.map(row => ({
      sites: row.sites, packs: row.packs, longestSeconds: row.longestSeconds,
      crewMinutesPerVisit: row.minutes, attempts: row.attempts, seasons: row.seasons,
      purchaseCents: row.eachCents, firstSeasonCents: row.firstSeasonCents, seasonalCents: row.seasonalCents,
      seasonalPremiumCents: row.seasonalCents - service.seasonalCents,
    })) ?? [] }
  })
  const markerInputs = marking ? { observationSeconds: marking.observationSeconds, positionSeconds: marking.positionSeconds,
    outside: marking.outside } : null
  return { inputs, markerInputs, limits, bands, serviceSeasonalCents: service.seasonalCents, evidence: 'forecast',
    simulationPassed: false, physicalPerformanceVerified: false, growerAcceptanceVerified: false }
}
