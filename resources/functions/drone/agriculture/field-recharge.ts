import { surveyChargingBay, surveyPackInputs } from '../mapping/packs'
import { calculateFarmCosts } from './cost-ledger'
import { siteLedger } from './demo-site-costs'

interface Layout {
  sites: number
  packs: number
  power: { availableWh: number }
  halves: { flights: { seconds: number }[] }[]
  surveySeconds: number
  simulatorBlockers: string[]
}

interface Limits {
  legMinutes: number
  moveMinutes: number
  travelMinutes: number
  setupMinutes: number
  processingMinutes: number
  fieldMinutes: number
  chargedPacks: number
  packSeconds: number
}

// One stationary bay at the entrance. The crew takes an entire site's
// packs together. No handoffs or charging while walking between sites.
export function fieldRecharge(layout: Layout, inventory: unknown, limits: Limits) {
  const { swapSeconds, preparationSeconds, chargerSeconds, bay } = surveyPackInputs(layout.power.availableWh, inventory)
  const flights = layout.halves.flatMap(half => half.flights.map(flight => flight.seconds))
  const { sites, packs, surveySeconds } = layout
  if (!bay || sites !== 7 || packs !== 28 || layout.halves.length !== 2 || flights.length !== 4
    || flights.some(value => !Number.isSafeInteger(value) || value < 1 || value > 720)
    || surveySeconds !== sites * flights.reduce((sum, value) => sum + value, 0) + (packs - 1) * swapSeconds)
    throw new RangeError('Expected the seven-site loaded layout and a matching supervised pack profile')
  for (const value of [limits.legMinutes, limits.moveMinutes, limits.travelMinutes, limits.setupMinutes,
    limits.processingMinutes, limits.fieldMinutes, limits.chargedPacks, limits.packSeconds])
    if (!Number.isSafeInteger(value) || value < 0 || value > 1440) throw new RangeError('Invalid field limit')
  if (!limits.legMinutes) throw new RangeError('Expected a return walk to the bay')
  const leg = limits.legMinutes * 60
  function schedule(stock: number) {
    const station = surveyChargingBay(preparationSeconds, chargerSeconds)
    const reuse = stock < packs
    const ready = Array<number>(stock).fill(0)
    let clock = 0, waiting = 0
    const stops = []
    for (let site = 0; site < sites; site++) {
      const ids = flights.map((_, i) => (site * flights.length + i) % stock)
      const waitSeconds = Math.max(0, ...ids.map(id => ready[id]! - clock))
      waiting += waitSeconds
      clock += waitSeconds
      const departSeconds = clock
      clock += reuse || !site ? leg : limits.moveMinutes * 60
      const sorties = ids.map((id, i) => {
        if (site || i) clock += swapSeconds
        const startSeconds = clock
        clock += flights[i]!
        return { pack: id + 1, startSeconds, landedSeconds: clock }
      })
      const returns = reuse || site === sites - 1
      if (returns) clock += leg
      const charges = []
      for (const [i, id] of ids.entries()) {
        if (site * flights.length + i + stock >= packs) break
        const service = station.enqueue(clock)
        ready[id] = service.readySeconds
        charges.push({ pack: id + 1, ...service })
      }
      stops.push({ site: site + 1, waitSeconds, departSeconds, sorties, returnSeconds: returns ? clock : null, charges })
    }
    const fieldMinutes = Math.ceil(clock / 60)
    const operatorMinutes = limits.travelMinutes + limits.setupMinutes + fieldMinutes + limits.processingMinutes
    // Pay the second person for the whole trip including idle time. They
    // travel with the operator and leave before off-site processing.
    const supervisorMinutes = reuse ? operatorMinutes - limits.processingMinutes : 0
    const extraPacks = Math.max(0, stock - limits.chargedPacks)
    const extraMinutes = Math.max(0, fieldMinutes - limits.fieldMinutes)
    const extraSeconds = Math.max(0, Math.max(...flights) - limits.packSeconds)
    // Separate sensitivity case. All stock requires a bay cycle before
    // departure. A single paid role covers the entire queue, including prep.
    const preVisitMinutes = Math.ceil((preparationSeconds + stock * chargerSeconds) / 60)
    return { stock, recharges: packs - stock, waitSeconds: waiting, fieldMinutes, operatorMinutes, supervisorMinutes, preVisitMinutes,
      supervisedSeconds: station.supervision(), extraPacks, extraMinutes, extraSeconds,
      fits: !extraPacks && !extraMinutes && !extraSeconds, stops }
  }
  const schedules = Array.from({ length: packs - flights.length + 1 }, (_, i) => schedule(i + flights.length))
  const minimum = schedules.find(row => row.fits)
  return { limits, preparationSeconds, chargerSeconds, swapSeconds, simulationPassed: false, physicalFlightEnabled: false,
    simulatorBlockers: layout.simulatorBlockers, minimumStock: minimum?.stock ?? null, minimumTimeline: minimum?.stops ?? null,
    alternatives: schedules.map(({ stops: _stops, ...row }) => row) }
}

export function priceFieldRecharge(shared: string, plan: ReturnType<typeof fieldRecharge>, twoPackCents: number, packCents?: number) {
  const eligible = plan.alternatives.filter(row => row.fits)
  if (!eligible.length) return []
  const ledger = siteLedger(shared, eligible.flatMap(row => {
    const minutes = row.operatorMinutes + row.supervisorMinutes
    return [
      { name: 'stock-' + row.stock, packs: row.stock, minutes },
      { name: 'prepared-' + row.stock, packs: row.stock, minutes: minutes + row.preVisitMinutes },
    ]
  }), twoPackCents, packCents)
  const report = calculateFarmCosts(ledger)
  const service = report.results.find(row => row.name === 'service')
  if (report.status !== 'complete' || report.evidence !== 'forecast' || report.task !== 'mapping'
    || report.currency !== 'USD' || report.requested !== 400000 || report.workItems !== 4 || !service)
    throw new TypeError('Expected a complete four-farm forecast')
  return eligible.map(({ stock, operatorMinutes, supervisorMinutes, preVisitMinutes }) => {
    const bid = report.results.find(row => row.name === 'stock-' + stock)
    const prepared = report.results.find(row => row.name === 'prepared-' + stock)
    if (!bid || !prepared || bid.attempts !== 5 || bid.crewMinutes !== 5 * (operatorMinutes + supervisorMinutes)
      || prepared.crewMinutes !== bid.crewMinutes + 5 * preVisitMinutes || bid.hourlyCents !== 2400)
      throw new TypeError('Expected five paid visits')
    return { stock, purchaseCents: bid.purchaseCents, seasonalCents: bid.seasonalCents, firstSeasonCents: bid.firstSeasonCents,
      supervisorCents: supervisorMinutes * bid.hourlyCents * bid.attempts / 60,
      withPreVisitLabour: { firstSeasonCents: prepared.firstSeasonCents, seasonalCents: prepared.seasonalCents,
        seasonalPremiumCents: prepared.seasonalCents - service.seasonalCents },
      seasonalPremiumCents: bid.seasonalCents - service.seasonalCents }
  })
}
