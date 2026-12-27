import { createHash } from 'node:crypto'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { validatePlainData } from '../shared/plain-data'
import { collectSurveyCampaign } from './campaign-collection'
import { SurveyCollectionLimit } from './capture-limits'
import { exposureModel } from './exposure'
import { prepareDirections } from './headings'
import { surveyPackInputs } from './packs'
import type { SurveyConfig } from './types'

function digest(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

function summarize(headingDeg: number, report: Awaited<ReturnType<typeof collectSurveyCampaign>>) {
  const { map, coverage, flightsCompleted, captures, flights, visit } = report
  if (!visit) throw new Error('Missing simulated visit')
  return {
    headingDeg, flightsCompleted, attempted: flights.length, captures,
    stopped: flightsCompleted ? null : { status: flights.at(-1)?.status, reason: flights.at(-1)?.reason },
    interior: { multiple: map.multiple, missing: map.missing, single: map.single },
    footprint: { samples: coverage.areaSamples, multiple: coverage.overlappingSamples },
    edge: map.edge, blockers: visit.blockers, selected: visit.selected, oneFullRemap: visit.oneFullRemap,
  }
}

type Result = ReturnType<typeof summarize>

function preferred(candidate: Result, prior: Result | null) {
  const a = candidate.selected, b = prior?.selected
  if (!a) return false
  if (!b) return true
  // Keep the first tested heading on an exact tie.
  return a.totalCents !== b.totalCents ? a.totalCents < b.totalCents
    : a.packs !== b.packs ? a.packs < b.packs : a.visit!.totalSeconds < b.visit!.totalSeconds
}

/** Compare independent rehearsals of one field. Never merge coverage or
 * costs across directions, and never replace the requested configuration. */
export async function compareSimulatedHeadings(input: unknown, packs: unknown, seconds: number, readoutUs?: number, output?: string) {
  if (!Number.isInteger(seconds) || seconds < 8 || seconds > 120) throw new RangeError('Invalid simulation duration')
  validatePlainData(packs, { maxNodes: 2048, maxDepth: 8, maxWireBytes: 65536, onError: () => { throw new TypeError('Invalid survey packs input') } })
  validatePlainData(input, { maxNodes: 65536, maxDepth: 10, maxWireBytes: 8 * 1024 * 1024, onError: () => { throw new TypeError('Invalid survey input') } })
  const inventory = structuredClone(packs)
  const settings = structuredClone(input)
  const directions = prepareDirections(settings, undefined, inventory)
  const config = settings as SurveyConfig
  const budget = surveyPackInputs(config.power.availableWh, inventory)
  if (budget.chargedPackLimit === null) throw new TypeError('Supply survey-packs-v3 for a simulated visit')
  if (readoutUs !== undefined) exposureModel({ config }, readoutUs)
  const plan = await directions.compare()
  const skipped = [], overBudget = []
  const results: Result[] = []
  let best: Result | null = null
  for (const option of plan.options) {
    const { headingDeg, simulatorBlockers, eligible, missed, singleView, edgeMissed, edgeSingleView, totalCents } = option
    if (!eligible || simulatorBlockers.length) {
      skipped.push({ headingDeg, simulatorBlockers, missed, singleView, edgeMissed, edgeSingleView,
        noAreaSamples: !option.samples, noSchedule: totalCents === null })
      continue
    }
    // Run sequentially to bound image memory. Any unexpected collection
    // error invalidates the comparison rather than silently dropping a rival.
    let campaign
    try { campaign = await collectSurveyCampaign({ ...config, headingDeg }, seconds, readoutUs, undefined, inventory) }
    catch (error) {
      if (!(error instanceof SurveyCollectionLimit)) throw error
      overBudget.push({ headingDeg, resource: error.resource, actual: error.actual, limit: error.limit, reason: error.message })
      continue
    }
    const row = summarize(headingDeg, campaign)
    results.push(row)
    if (preferred(row, best)) best = row
  }
  const serialize = (value: unknown) => JSON.stringify(value, null, 2) + '\n'
  const original = serialize(config), packFile = serialize(inventory)
  const selected = best && serialize({ ...config, headingDeg: best.headingDeg })
  const report = {
    profile: 'simulated-survey-headings-v1', physicalFlightEnabled: false, fieldAcceptanceVerified: false,
    requested: directions.requested, seconds, readoutUs: readoutUs ?? null, visits: budget.visits,
    requestedSha256: digest(original), packsSha256: digest(packFile), selectedSha256: selected && digest(selected),
    plannedCandidate: plan.simulatorCandidate?.headingDeg ?? null, rejected: plan.rejected, skipped, overBudget,
    results, eligible: results.filter(row => row.selected).length, best,
  }
  if (output !== undefined) {
    const entries = [{ path: 'requested.json', contents: original }, { path: 'survey-packs.json', contents: packFile }]
    if (selected) entries.push({ path: 'selected.json', contents: selected })
    await writeCompletedArtifact(output, entries, serialize(report))
  }
  return report
}
