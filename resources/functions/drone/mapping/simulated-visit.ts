import type { campaignMap } from './campaign-map'
import type { createSurveyCampaign } from './planner'
import type { footprintCoverage, surveyQuality } from './quality'
import { budgetSurveyPacks, fullRemapCost, surveyPackInputs } from './packs'

type Campaign = ReturnType<typeof createSurveyCampaign>
type Projection = ReturnType<ReturnType<typeof campaignMap>['summary']>
type Observed = ReturnType<typeof surveyQuality>['observed']

export interface SimulatedFlightObservation { endMs: number, observed: Observed }

export function visitInventory(campaign: Campaign, input: unknown) {
  const packs = surveyPackInputs(campaign.config.power.availableWh, input)
  if (packs.chargedPackLimit === null) throw new TypeError('A simulated visit requires survey-packs-v3 with charged inventory and whole visit costs')
  return structuredClone(packs.raw)
}

export function simulatedVisit(campaign: Campaign, inventory: unknown, complete: boolean,
  observations: SimulatedFlightObservation[], map: Projection, footprint: ReturnType<typeof footprintCoverage>) {
  const blockers = new Set<string>()
  if (!complete || observations.length !== campaign.flights.length) blockers.add('incomplete-campaign')
  const planned = campaign.coverage
  if (!planned.areaSamples || planned.overlappingSamples !== planned.areaSamples) blockers.add('planned-interior')
  if (!planned.edge.samples || planned.edge.multiple !== planned.edge.samples) blockers.add('planned-edge')
  if (!map.multiple || map.missing || map.single || !footprint.areaSamples || footprint.overlappingSamples !== footprint.areaSamples)
    blockers.add('simulated-interior')
  if (!map.edge.samples || map.edge.multiple !== map.edge.samples) blockers.add('simulated-edge')

  const timing = observations.map(({ endMs, observed }, i) => {
    if (!Number.isFinite(endMs) || endMs <= 0) throw new RangeError('Invalid simulated flight clock')
    if (observed.missingFromEstimate) blockers.add('capture-shortfall')
    if (observed.lanes.some(lane => !lane.captures || lane.plannedSpacingExceeded)) blockers.add('lane-spacing')
    if (observed.maximumTranslationMotionAtPlannedGsdPx === null) blockers.add('no-exposure')
    else if (observed.maximumTranslationMotionAtPlannedGsdPx > 1)
      blockers.add('image-motion')
    const plannedSeconds = campaign.flights[i]!.estimatedSeconds
    // Independent clocks start at zero. Include startup on every flight.
    const seconds = Math.max(plannedSeconds, endMs / 1000)
    const requiredWh = seconds * campaign.config.power.hoverW / 3600
    if (requiredWh > campaign.usableWhPerFlight) blockers.add('energy-reserve')
    return { plannedSeconds, endMs, seconds, requiredWh }
  })
  // A stopped run has no observations for the remaining flights. Never
  // substitute the time or price of the completed prefix for a full visit.
  const budget = complete && timing.length === campaign.flights.length ? budgetSurveyPacks({
    ...campaign, flights: campaign.flights.map((flight, i) => ({ ...flight, estimatedSeconds: timing[i]!.seconds })),
  }, inventory) : null
  if (budget && !budget.selected) blockers.add(budget.minimumPacksInWindow === null ? 'visit-window' : 'charged-inventory')
  return {
    profile: 'simulated-survey-visit-v1', physicalFlightEnabled: false, fieldAcceptanceVerified: false,
    areaM2: campaign.areaM2, timing, usableWhPerFlight: campaign.usableWhPerFlight,
    inputs: budget?.inputs ?? inventory, minimumPacksInWindow: budget?.minimumPacksInWindow ?? null,
    fastestSeconds: budget ? Math.min(...budget.alternatives.map(option => option.visit!.totalSeconds)) : null,
    blockers: [...blockers], selected: blockers.size ? null : budget?.selected ?? null,
    oneFullRemap: blockers.size || !budget ? null : fullRemapCost(budget),
    assumptions: budget?.assumptions ?? [],
  }
}
