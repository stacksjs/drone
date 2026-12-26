import type { analyzeFarmCosts } from './cost-ledger'
import { headingSummary } from '../mapping/headings'
import { budgetSurveyPacks, surveyPackInputs } from '../mapping/packs'
import { createSurveyCampaign } from '../mapping/planner'
import { SurveyDirectionError } from '../mapping/sorties'

type Analysis = ReturnType<typeof analyzeFarmCosts>
export interface SurveyCostInputs { option: string, config: unknown, packs: unknown, series?: unknown }

/**
 * Recomputes the survey and compares it with what one ledger option charges for each trip.
 * A saved plan is never trusted. The result supports a price or names why it does not.
 */
export function linkSurveyCosts({ report, attempts, work }: Analysis, inputs: SurveyCostInputs) {
  const entry = report.results.find(row => row.name === inputs.option)
  if (report.task !== 'mapping' || report.currency !== 'USD' || !entry || !entry.aircraft)
    throw new TypeError('Link one aircraft option from a mapping ledger in USD')
  const energy = (inputs.config as { power?: { availableWh?: number } } | null)?.power?.availableWh
  const { visit, crewCentsPerHour } = surveyPackInputs(energy!, inputs.packs)
  if (!visit) throw new TypeError('A linked visit needs travel, setup, processing and supervision times')
  const unsupported: { reason: string, planned?: number, ledger?: number, detail?: string }[] = []
  const base = { status: 'unsupported' as 'checked' | 'unsupported', option: entry.name, evidence: 'planned-only' as const, physicalFlightEnabled: false as const,
    inputs: { crewCentsPerHour, ...visit } }
  let campaign: ReturnType<typeof createSurveyCampaign>
  try { campaign = createSurveyCampaign(inputs.config, inputs.series) }
  catch (error) {
    if (!(error instanceof SurveyDirectionError)) throw error
    return { ...base, plan: null, simulatorBlockers: [], unsupported: [{ reason: 'survey-cannot-be-scheduled', detail: error.message }] }
  }
  const budget = budgetSurveyPacks(campaign, inputs.packs)
  const summary = headingSummary(campaign, inputs.packs, budget)
  const { selected } = budget, areaM2 = Math.round(campaign.areaM2)
  if (summary.missed || summary.singleView || summary.edgeMissed || summary.edgeSingleView)
    unsupported.push({ reason: 'planned-coverage-has-gaps' })
  if (!selected?.visit) unsupported.push({ reason: 'no-pack-schedule-fits-the-visit' })
  for (const [name, quantity] of work)
    if (quantity !== areaM2) unsupported.push({ reason: 'area-differs-from-plan', detail: name, planned: areaM2, ledger: quantity })
  if (entry.hourlyCents < crewCentsPerHour) unsupported.push({ reason: 'crew-rate-below-plan', planned: crewCentsPerHour, ledger: entry.hourlyCents })
  if (selected?.visit) {
    const minutes = Number((BigInt(Math.round(selected.visit.totalSeconds)) + 59n) / 60n)
    const supervision = Number((BigInt(visit.supervisorCentsPerHour) * BigInt(Math.round(selected.visit.supervisionSeconds)) + 3599n) / 3600n)
    if (entry.sharedCents < selected.inventoryCents) unsupported.push({ reason: 'pack-inventory-not-covered', planned: selected.inventoryCents, ledger: entry.sharedCents })
    // Every trip costs its own time and travel, including the ones that failed.
    for (const [detail, attempt] of attempts) {
      if (attempt.option !== entry.name) continue
      if (attempt.crewMinutes < minutes) unsupported.push({ reason: 'crew-time-below-plan', detail, planned: minutes, ledger: attempt.crewMinutes })
      if (attempt.travelCents < visit.roundTripCents) unsupported.push({ reason: 'travel-below-plan', detail, planned: visit.roundTripCents, ledger: attempt.travelCents })
      if (attempt.serviceCents + attempt.otherCents < supervision) unsupported.push({ reason: 'supervision-not-covered', detail, planned: supervision, ledger: attempt.serviceCents + attempt.otherCents })
    }
  }
  return {
    ...base, status: unsupported.length ? 'unsupported' as const : 'checked' as const,
    plan: { areaM2, flights: summary.flights, photos: summary.photos, requiredWh: summary.requiredWh, packs: selected?.packs ?? null, packInventoryCents: selected?.inventoryCents ?? null, visit: selected?.visit ?? null },
    // A planned price never implies that the simulator, still less an aircraft, can fly it.
    simulatorBlockers: summary.simulatorBlockers, unsupported,
  }
}
