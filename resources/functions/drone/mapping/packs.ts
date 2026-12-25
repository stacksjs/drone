import type { createSurveyCampaign } from './planner'
import { int, record } from '../agriculture/patrol-input'

type Campaign = ReturnType<typeof createSurveyCampaign>

function visitInputs(input: unknown) {
  const raw = record(input, 'outboundSeconds setupSeconds packDownSeconds returnSeconds processingSeconds roundTripCents supervisorCentsPerHour')
  return {
    outboundSeconds: int(raw.outboundSeconds, 0, 86400), setupSeconds: int(raw.setupSeconds, 0, 86400),
    packDownSeconds: int(raw.packDownSeconds, 0, 86400), returnSeconds: int(raw.returnSeconds, 0, 86400),
    processingSeconds: int(raw.processingSeconds, 0, 86400), roundTripCents: int(raw.roundTripCents, 0, 1000000),
    supervisorCentsPerHour: int(raw.supervisorCentsPerHour, 0, 1000000),
  }
}

export function surveyPackInputs(availableWh: number, input: unknown) {
  const profile = input && typeof input === 'object' && 'profile' in input ? input.profile : null
  const limited = profile === 'survey-packs-v3'
  const extended = limited || profile === 'survey-packs-v2'
  const raw = record(input, 'profile packWh windowSeconds swapSeconds supervisedRecharge packCents crewCentsPerHour visits' + (extended ? ' visit' : '')
    + (limited ? ' chargedPackLimit' : ''))
  const chargedPackLimit = limited ? int(raw.chargedPackLimit, 0, Number.MAX_SAFE_INTEGER) : null
  const visit = extended ? visitInputs(raw.visit) : null
  if ((!extended && raw.profile !== 'survey-packs-v1') || raw.packWh !== availableWh)
    throw new TypeError('Pack profile or declared energy does not match the campaign')
  const windowSeconds = int(raw.windowSeconds, 1, 86400), swapSeconds = int(raw.swapSeconds, 1, 3600)
  const packCents = int(raw.packCents, 1, 1000000), crewCentsPerHour = int(raw.crewCentsPerHour, 0, 1000000)
  const visits = int(raw.visits, 1, 1000)
  const bay = raw.supervisedRecharge === null ? null : record(raw.supervisedRecharge, 'preparationSeconds chargerSeconds')
  const preparationSeconds = bay ? int(bay.preparationSeconds, 1, 86400) : 0
  const chargerSeconds = bay ? int(bay.chargerSeconds, 1, 86400) : 0
  return { raw, chargedPackLimit, visit, windowSeconds, swapSeconds, packCents, crewCentsPerHour, visits, bay, preparationSeconds, chargerSeconds }
}

type PackInputs = ReturnType<typeof surveyPackInputs>

function ceilPerHour(rateCentsPerHour: number, seconds: number, visits: number): number {
  const total = (BigInt(rateCentsPerHour) * BigInt(seconds) * BigInt(visits) + 3599n) / 3600n
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Operating charge exceeds safe integer range')
  return Number(total)
}

// Round each labour category once across the entire workload. Never
// multiply a rounded per-trip rate when estimating the cost of a repeat.
function operatingCharges(inputs: Pick<PackInputs, 'visits' | 'crewCentsPerHour' | 'visit'>, totalSeconds: number, supervisionSeconds: number) {
  const { visits, crewCentsPerHour, visit } = inputs
  const crewCents = ceilPerHour(crewCentsPerHour, totalSeconds, visits)
  const travelCents = visit ? visit.roundTripCents * visits : 0
  const supervisionCents = visit ? ceilPerHour(visit.supervisorCentsPerHour, supervisionSeconds, visits) : 0
  return { crewCents, travelCents, supervisionCents }
}

/** Identical preparation times may overlap. One bay processes the queue in arrival order. */
export function surveyChargingBay(preparationSeconds: number, chargerSeconds: number) {
  let bayFree = 0, supervisionSeconds = 0
  function enqueue(arrival: number) {
    const startSeconds = Math.max(arrival + preparationSeconds, bayFree)
    const readySeconds = startSeconds + chargerSeconds
    supervisionSeconds += readySeconds - Math.max(arrival, bayFree)
    bayFree = readySeconds
    return { startSeconds, readySeconds }
  }
  return { enqueue, supervision: () => supervisionSeconds }
}

/** One aircraft and optionally one independently supervised charging bay. No charger control. */
export function budgetSurveyPacks(campaign: Campaign, input: unknown) {
  const { raw, chargedPackLimit, visit, windowSeconds, swapSeconds, packCents, crewCentsPerHour, visits, bay, preparationSeconds, chargerSeconds }
    = surveyPackInputs(campaign.config.power.availableWh, input)
  const count = campaign.flights.length
  function schedule(packs: number) {
    // Equal service durations preserve landing order. Use all initially full packs before reusing one.
    const ready = Array<number>(packs).fill(0)
    let landed = 0, waiting = 0
    const station = surveyChargingBay(preparationSeconds, chargerSeconds)
    const timeline = campaign.flights.map((flight, i) => {
      const pack = i % packs, wait = Math.max(0, ready[pack]! - landed)
      waiting += wait
      const start = landed + wait + (i ? swapSeconds : 0)
      landed = start + Math.ceil(flight.estimatedSeconds)
      let recharge = null
      if (i + packs < count) {
        recharge = station.enqueue(landed)
        ready[pack] = recharge.readySeconds
      }
      return { flight: i + 1, pack: pack + 1, waitSeconds: wait, startSeconds: start, endSeconds: landed, recharge }
    })
    const supervisionSeconds = station.supervision()
    const inventoryCents = packs * packCents
    const onSiteSeconds = visit ? visit.setupSeconds + landed + visit.packDownSeconds : landed
    const totalSeconds = visit ? visit.outboundSeconds + onSiteSeconds + visit.returnSeconds + visit.processingSeconds : landed
    const { crewCents, travelCents, supervisionCents } = operatingCharges({ visits, crewCentsPerHour, visit }, totalSeconds, supervisionSeconds)
    return { packs, recharges: count - packs, waitSeconds: waiting, elapsedSeconds: landed, meetsWindow: totalSeconds <= windowSeconds,
      ...(chargedPackLimit !== null && { withinInventory: packs <= chargedPackLimit }),
      ...(visit && { visit: { onSiteSeconds, totalSeconds, supervisionSeconds, supervisionCents, travelCents } }),
      inventoryCents, crewCents, totalCents: inventoryCents + crewCents + travelCents + supervisionCents, timeline }
  }
  const alternatives = []
  let selected: ReturnType<typeof schedule> | null = null
  for (let packs = bay ? 1 : count; packs <= count; packs++) {
    const result = schedule(packs)
    const { timeline: _timeline, ...summary } = result
    alternatives.push(summary)
    if (result.meetsWindow && result.withinInventory !== false && (!selected || result.totalCents < selected.totalCents)) selected = result
  }
  return {
    profile: raw.profile, evidence: 'planned-only', physicalFlightEnabled: false,
    inputs: { ...(chargedPackLimit !== null && { chargedPackLimit }), packWh: raw.packWh, windowSeconds, swapSeconds, supervisedRecharge: bay ? { preparationSeconds, chargerSeconds } : null,
      packCents, crewCentsPerHour, visits, ...(visit && { visit }) },
    minimumPacksInWindow: alternatives.find(a => a.meetsWindow)?.packs ?? null, alternatives, selected,
    assumptions: [
      ...(chargedPackLimit !== null ? ['Selection is limited to charged packs available at departure. The minimum for the window ignores this limit. Pack costs still count the inventory used once.'] : []),
      'Each visit starts with all packs full. A fresh pack is fitted after it becomes available. Each flight duration rounds up to whole seconds.',
      'Recharge requires independent supervision. Preparation can overlap other work. One bay serves packs in landing order.',
      visit
        ? 'Window covers departure through processing after return. Timeline starts after setup. Independent supervision runs from each reused pack landing through readiness. USD includes packs, crew, supervision and round trips. Aircraft, charger, wear, electricity and between-visit recovery are excluded.'
        : 'USD comparison includes initial pack purchases and crew time across visits. Charger, wear, travel, electricity and between-visit recovery are excluded.',
      'Lowest modeled cost within the time window for this fixed lane partition. Equal costs favor fewer packs. No aircraft or battery is qualified.',
    ],
  }
}

/** Keep the declared costs visible when no flight plan exists to price. */
export function unscheduledPackBudget(availableWh: number, input: unknown) {
  const { raw } = surveyPackInputs(availableWh, input)
  return {
    profile: raw.profile, evidence: 'planned-only', physicalFlightEnabled: false, inputs: raw, selected: null,
    unsupported: ['flight count', 'pack inventory', 'time on site', 'crew cost', 'supervision', 'price'],
  }
}

/** One extra full trip on the selected schedule, with the same pack inventory. */
export function fullRemapCost(budget: ReturnType<typeof budgetSurveyPacks>) {
  const { selected, inputs } = budget
  if (!selected?.visit || !inputs.visit || inputs.visits === 1000) return null
  const attempts = inputs.visits + 1
  const { totalSeconds, supervisionSeconds } = selected.visit
  const charges = operatingCharges({ visits: attempts, crewCentsPerHour: inputs.crewCentsPerHour, visit: inputs.visit }, totalSeconds, supervisionSeconds)
  const totalCents = selected.inventoryCents + charges.crewCents + charges.travelCents + charges.supervisionCents
  return { attempts, inventoryCents: selected.inventoryCents, ...charges, totalCents, extraCents: totalCents - selected.totalCents }
}
