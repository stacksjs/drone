import type { createSurveyCampaign } from './planner'
import { int, record } from '../agriculture/patrol-input'

type Campaign = ReturnType<typeof createSurveyCampaign>

/** One aircraft and optionally one independently supervised charging bay. No charger control. */
export function budgetSurveyPacks(campaign: Campaign, input: unknown) {
  const raw = record(input, 'profile packWh windowSeconds swapSeconds supervisedRecharge packCents crewCentsPerHour visits')
  if (raw.profile !== 'survey-packs-v1' || raw.packWh !== campaign.config.power.availableWh)
    throw new TypeError('Pack profile or declared energy does not match the campaign')
  const windowSeconds = int(raw.windowSeconds, 1, 86400), swapSeconds = int(raw.swapSeconds, 1, 3600)
  const packCents = int(raw.packCents, 1, 1000000), crewCentsPerHour = int(raw.crewCentsPerHour, 0, 1000000)
  const visits = int(raw.visits, 1, 1000)
  const bay = raw.supervisedRecharge === null ? null : record(raw.supervisedRecharge, 'preparationSeconds chargerSeconds')
  const preparationSeconds = bay ? int(bay.preparationSeconds, 1, 86400) : 0
  const chargerSeconds = bay ? int(bay.chargerSeconds, 1, 86400) : 0
  const count = campaign.flights.length
  function schedule(packs: number) {
    // Equal service durations preserve landing order. Use all initially full packs before reusing one.
    const ready = Array<number>(packs).fill(0)
    let landed = 0, bayFree = 0, waiting = 0
    const timeline = campaign.flights.map((flight, i) => {
      const pack = i % packs, wait = Math.max(0, ready[pack]! - landed)
      waiting += wait
      const start = landed + wait + (i ? swapSeconds : 0)
      landed = start + Math.ceil(flight.estimatedSeconds)
      let recharge = null
      if (i + packs < count) {
        const begin = Math.max(landed + preparationSeconds, bayFree)
        bayFree = begin + chargerSeconds
        ready[pack] = bayFree
        recharge = { startSeconds: begin, readySeconds: bayFree }
      }
      return { flight: i + 1, pack: pack + 1, waitSeconds: wait, startSeconds: start, endSeconds: landed, recharge }
    })
    const inventoryCents = packs * packCents
    const crewCents = Math.ceil(crewCentsPerHour * landed * visits / 3600)
    return { packs, recharges: count - packs, waitSeconds: waiting, elapsedSeconds: landed, meetsWindow: landed <= windowSeconds,
      inventoryCents, crewCents, totalCents: inventoryCents + crewCents, timeline }
  }
  const alternatives = []
  let selected: ReturnType<typeof schedule> | null = null
  for (let packs = bay ? 1 : count; packs <= count; packs++) {
    const result = schedule(packs)
    const { timeline: _timeline, ...summary } = result
    alternatives.push(summary)
    if (result.meetsWindow && (!selected || result.totalCents < selected.totalCents)) selected = result
  }
  return {
    profile: raw.profile, evidence: 'planned-only', physicalFlightEnabled: false,
    inputs: { packWh: raw.packWh, windowSeconds, swapSeconds, supervisedRecharge: bay ? { preparationSeconds, chargerSeconds } : null,
      packCents, crewCentsPerHour, visits },
    minimumPacksInWindow: alternatives.find(a => a.meetsWindow)?.packs ?? null, alternatives, selected,
    assumptions: [
      'Each visit starts with all packs full. A fresh pack is fitted after it becomes available. Each flight duration rounds up to whole seconds.',
      'Recharge requires independent supervision. Preparation can overlap other work. One bay serves packs in landing order.',
      'USD comparison includes initial pack purchases and crew time across visits. Charger, wear, travel, electricity and between-visit recovery are excluded.',
      'Lowest modeled cost within the time window for this fixed lane partition. Equal costs favor fewer packs. No aircraft or battery is qualified.',
    ],
  }
}
