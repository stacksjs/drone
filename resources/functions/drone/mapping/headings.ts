import type { SurveyConfig } from './types'
import { SurveyDirectionError } from './sorties'
import { budgetSurveyPacks, surveyPackInputs } from './packs'
import { createSurveyCampaign } from './planner'
import { combinedCaptureLimit } from './capture-limits'

type Campaign = ReturnType<typeof createSurveyCampaign>

export function headingSummary(plan: Campaign, packs?: unknown, precomputedBudget?: ReturnType<typeof budgetSurveyPacks>) {
  const budget = precomputedBudget ?? (packs === undefined ? null : budgetSurveyPacks(plan, packs))
  const { areaSamples, coveredSamples, overlappingSamples, edge } = plan.coverage
  const missed = areaSamples - coveredSamples
  const singleView = coveredSamples - overlappingSamples
  const blockers = new Set(plan.flights.flatMap(flight => flight.ownedSimulator.blockers))
  if (plan.estimatedPhotos > combinedCaptureLimit(plan.config.calibration.output)) blockers.add('combined-image-budget')
  return {
    ...(plan.series && { series: structuredClone(plan.series) }),
    ...(budget?.inputs.visit && {
      visit: budget.selected?.visit ?? null, windowSeconds: budget.inputs.windowSeconds,
      ...(budget.inputs.chargedPackLimit !== undefined && {
        chargedPackLimit: budget.inputs.chargedPackLimit,
        minimumPacksInWindow: budget.minimumPacksInWindow,
      }),
      fastestSeconds: Math.min(...budget.alternatives.map(a => a.visit!.totalSeconds)),
    }),
    headingDeg: plan.config.headingDeg, lanes: plan.lanes.length, photos: plan.estimatedPhotos,
    simulatorBlockers: [...blockers],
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
  return (await compareHeadingScenarios(original, [packs], progress))[0]!
}

/** Reuse each geometric sweep across pack and crew scenarios. Only retain summaries. */
export async function compareHeadingScenarios(original: Campaign, scenarios: readonly unknown[], progress?: (done: number) => Promise<void>) {
  if (original.replay) throw new TypeError('Use a geometric campaign without recorded timing')
  // Only declared constraints transfer. Recompute counts, storage and timing for each geometry.
  const storage = original.series
  const series = storage && { profile: storage.profile, perSeriesMiB: storage.perSeriesMiB, maxCycleMs: storage.maxCycleMs }
  return rankDirections(original.config, original, series, scenarios, progress)
}

/** A failed sweep leaves the requested direction unselected. Never silently substitute a different map. */
export function prepareDirections(input: unknown, series?: unknown, packs?: unknown) {
  let original: Campaign | null = null
  let rejection = ''
  try { original = createSurveyCampaign(input, series) }
  catch (error) {
    if (!(error instanceof SurveyDirectionError)) throw error
    rejection = error.message
  }
  // Direction errors are raised only after validating the shared survey and storage constraints.
  const config = original?.config ?? structuredClone(input as SurveyConfig)
  if (packs !== undefined) surveyPackInputs(config.power.availableWh, packs)
  return {
    original, rejection, requested: config.headingDeg,
    compare: async (progress?: (done: number) => Promise<void>) => (await rankDirections(config, original, series, [packs], progress))[0]!,
    preview: (headingDeg: number) => createSurveyCampaign({ ...config, headingDeg }, series),
  }
}

async function rankDirections(config: SurveyConfig, original: Campaign | null, series: unknown, scenarios: readonly unknown[], progress?: (done: number) => Promise<void>) {
  if (!scenarios.length || scenarios.length > 24) throw new RangeError('Supply 1 to 24 survey scenarios')
  const runs = Array.from(scenarios, packs => ({ packs, options: [] as Option[] }))
  const rejected: { headingDeg: number, reason: string }[] = []
  for (let i = 0; i < 24; i++) {
    if (i && progress) await progress(i)
    const angle = config.headingDeg + i * 15
    const headingDeg = angle > 180 ? angle - 360 : angle
    let plan = original
    if (i || !plan) {
      try { plan = createSurveyCampaign({ ...config, headingDeg }, series) }
      catch (error) {
        if (!(error instanceof SurveyDirectionError)) throw error
        rejected.push({ headingDeg, reason: error.message })
        continue
      }
    }
    for (const run of runs) run.options.push(headingSummary(plan, run.packs))
  }
  return runs.map(({ options }) => rankOptions(options, rejected))
}

function rankOptions(options: Option[], rejected: { headingDeg: number, reason: string }[]) {
  let best: Option | null = null
  let simulatorCandidate: Option | null = null
  for (const row of options) {
    if (!row.eligible) continue
    if (!best || compare(row, best) < 0) best = row
    if (!row.simulatorBlockers.length && (!simulatorCandidate || compare(row, simulatorCandidate) < 0))
      simulatorCandidate = row
  }
  return { evidence: 'planned-only', physicalFlightEnabled: false, options, rejected: structuredClone(rejected), best, simulatorCandidate }
}
