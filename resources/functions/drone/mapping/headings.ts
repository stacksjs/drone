import { budgetSurveyPacks } from './packs'
import { createSurveyCampaign } from './planner'

type Campaign = ReturnType<typeof createSurveyCampaign>

export function headingSummary(plan: Campaign, packs?: unknown) {
  const budget = packs === undefined ? null : budgetSurveyPacks(plan, packs)
  const { areaSamples, coveredSamples, overlappingSamples, edge } = plan.coverage
  const missed = areaSamples - coveredSamples
  const singleView = coveredSamples - overlappingSamples
  return {
    ...(plan.series && { series: plan.series }),
    ...(budget?.inputs.visit && {
      visit: budget.selected?.visit ?? null, windowSeconds: budget.inputs.windowSeconds,
      fastestSeconds: Math.min(...budget.alternatives.map(a => a.visit!.totalSeconds)),
    }),
    headingDeg: plan.config.headingDeg, lanes: plan.lanes.length, photos: plan.estimatedPhotos,
    flights: plan.flights.length, estimatedSeconds: plan.estimatedSeconds, requiredWh: plan.requiredWh,
    samples: areaSamples, missed, singleView,
    edgeSamples: edge.samples, edgeMissed: edge.missingM.length, edgeSingleView: edge.singleM.length,
    visits: budget?.inputs.visits ?? null, packs: budget?.selected?.packs ?? null, totalCents: budget?.selected?.totalCents ?? null,
    eligible: areaSamples > 0 && missed === 0 && singleView === 0 && edge.multiple === edge.samples && (!budget || !!budget.selected),
  }
}

type Option = ReturnType<typeof headingSummary>

function compare(a: Option, b: Option) {
  return (a.totalCents ?? 0) - (b.totalCents ?? 0) || a.flights - b.flights
    || Math.round(a.requiredWh * 1000) - Math.round(b.requiredWh * 1000)
}

/** Compare whole ordered sweeps, including reverse starts. Never change the input campaign. */
export async function compareHeadings(original: Campaign, packs?: unknown, progress?: (done: number) => Promise<void>) {
  if (original.replay) throw new TypeError('Use a geometric campaign without recorded timing')
  // Only declared constraints transfer. Recompute counts, storage and timing for each geometry.
  const storage = original.series
  const series = storage && { profile: storage.profile, perSeriesMiB: storage.perSeriesMiB, maxCycleMs: storage.maxCycleMs }
  const options: Option[] = []
  const rejected: { headingDeg: number, reason: string }[] = []
  let best: Option | null = null
  for (let i = 0; i < 24; i++) {
    if (i && progress) await progress(i)
    const angle = original.config.headingDeg + i * 15
    const headingDeg = angle > 180 ? angle - 360 : angle
    let plan = original
    if (i) {
      try { plan = createSurveyCampaign({ ...original.config, headingDeg }, series) }
      catch (error) {
        if (!(error instanceof RangeError)) throw error
        rejected.push({ headingDeg, reason: error.message })
        continue
      }
    }
    const row = headingSummary(plan, packs)
    options.push(row)
    if (row.eligible && (!best || compare(row, best) < 0)) best = row
  }
  return { evidence: 'planned-only', physicalFlightEnabled: false, options, rejected, best }
}
