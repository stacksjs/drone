import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { processApplication } from '../resources/functions/drone/application/coverage'
import { simulateAerialApplication } from '../resources/functions/drone/application/runtime'
import { compareFarmCosts } from '../resources/functions/drone/agriculture/costs'
import { planFarmingObservation } from '../resources/functions/drone/agriculture/farming-plan'
import { compareFence } from '../resources/functions/drone/agriculture/fence'
import { reviewHarvest } from '../resources/functions/drone/agriculture/harvest'
import { analyzeHerd } from '../resources/functions/drone/agriculture/herd'
import { analyzePests } from '../resources/functions/drone/agriculture/pests'
import { compareRoots, rootPlan } from '../resources/functions/drone/agriculture/root-zone'
import { replayPx4Survey } from '../resources/functions/drone/drivers/px4-survey-replay'

function surveyReplay() {
  const flights: Parameters<typeof replayPx4Survey>[0] = JSON.parse(readFileSync('docs/px4-sitl-crosshatch.json', 'utf8'))
  const report = replayPx4Survey(flights)
  // Keep the annotation and narration tied to the recorded location of the gap.
  assert.deepEqual(report.legs.flatMap(leg => leg.lanes.filter(lane => lane.missing.length)),
    [{ id: 'lane-5', missing: [34], supportedMetres: 39 }])
  return flights.map(({ trace, end }, index) => {
    const leg = report.legs[index]!
    const supported = leg.lanes.reduce((sum, lane) => sum + lane.supportedMetres, 0)
    const planned = supported + leg.lanes.reduce((sum, lane) => sum + lane.missing.length, 0)
    let cursor = 0
    // Last recorded sample at each playback time. Never invent a position between frames.
    const samples = Array.from({ length: 501 }, (_, i) => {
      const time = trace.at(-1)![1] * i / 500
      while (cursor + 1 < trace.length && trace[cursor + 1]![1] <= time) cursor++
      const [, , north, east, , charge, , mode] = i === 500 ? trace.at(-1)! : trace[cursor]!
      return [Number((190 + east * 10).toFixed(2)), Number((235 - north * 10).toFixed(2)),
        i === 500 ? end.batteryPercent : charge, i === 500 ? 'LANDED' : mode.toUpperCase()]
    })
    return { supported, planned, minimum: leg.minimumBatteryPercent, lanes: leg.lanes.length, samples }
  })
}

// Project the committed training fixtures only. Never include a live record or observer return.
export async function seedFarmDemo() {
  const read = (path: string) => readFileSync('examples/' + path, 'utf8')
  const plan = await planFarmingObservation(read('farming-plan.json'))
  const { lanes, estimatedPhotos, areaM2 } = plan.plan.survey
  const roots = rootPlan(read('roots/plan.json'))
  const moisture = compareRoots(roots, new Map([200, 450].map(depth => [depth, read('roots/checks/' + depth + '.json')])), 1796641500000)
  const harvest = await reviewHarvest(read('harvest/plan.csv'), read('harvest/samples.csv'), '2026-09-02T11:00:00Z', read('harvest/review.csv'))
  const pests = analyzePests(read('pests/route.json'), read('pests/history.json'), 1796518500000)
  const herd = analyzeHerd(read('herd/block.json'), read('herd/occluded.json'), 1796631300000)
  const fence = compareFence(read('fence/route.json'), read('fence/prior.json'), read('fence/today.json'), 1796631300000)
  const dry = simulateAerialApplication(JSON.parse(read('application-aerial-water.json')), { testMode: true, authorizeImplement: false })
  const water = processApplication(dry)
  const ledger = read('farming-costs.csv')
  const comparison = compareFarmCosts(ledger)
  assert(comparison.status === 'complete' && comparison.currency === 'USD' && comparison.task === 'mapping' && comparison.evidence === 'synthetic')
  for (const source of [roots.evidence, harvest.source, pests.summary.source, herd.report.source, fence.report.source])
    assert.equal(source, 'synthetic')
  assert(!plan.physicalFlightEnabled && !harvest.harvestAuthorized && !moisture.prescriptionCreated && !pests.summary.treatmentAuthorized)
  assert(!dry.physicalFlightEnabled && dry.status === 'dry-completed' && water.emittedAmount === 0)
  return {
    flights: surveyReplay(),
    survey: { lanes: lanes.length, estimatedPhotos, areaM2: Number(areaM2.toFixed(2)) },
    roots: { trigger: moisture.triggerMm, sites: moisture.sites.map(s => ({ decision: s.decision, range: s.interval })) },
    harvest: harvest.zones.map(s => ({ name: s.zone, decision: s.decision, reasons: s.reasons })),
    pests: { alerts: pests.summary.currentAlerts, patches: pests.summary.patches,
      width: pests.report.plan.width, grid: Array.from(pests.report.timeline.at(-1)!.grid) },
    herd: { candidates: herd.summary.candidateCount, unresolved: herd.summary.unresolvedGroups,
      unseen: herd.summary.unseenCells, width: herd.report.width, grid: herd.report.grid },
    fence: { length: fence.summary.lengthMm / 1000, loss: fence.summary.flaggedMm / 1000, unknown: fence.summary.unknownMm / 1000,
      sections: fence.report.segments.map(s => s.spans.map(p => ({ state: p.state, start: p.fromMm / 1000, end: p.toMm / 1000 }))) },
    water: { emitted: water.emittedAmount, unit: water.unit,
      grid: water.cells.map(c => c.excludedAreaM2 ? 2 : c.prescribedAmount ? 1 : 0) },
    ledger,
  }
}

if (import.meta.main) {
  const seed = await seedFarmDemo()
  const json = JSON.stringify(seed, null, 2)
    .replace(/\[\s*[0-9.]+,\s*[0-9.]+,\s*[0-9]+,\s*"[A-Z]+"\s*\]/g, row => row.replace(/\s+/g, ''))
    .replace(/"grid": \[[\d,\s]+\]/g, grid => grid.replace(/\s+/g, ''))
  await Bun.write('resources/functions/drone/agriculture/demo-seed.json', json + '\n')
}
