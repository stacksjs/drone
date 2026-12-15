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
  const costs = compareFarmCosts(read('farming-costs.csv'))
  for (const source of [roots.evidence, harvest.source, pests.summary.source, herd.report.source, fence.report.source, costs.evidence])
    assert.equal(source, 'synthetic')
  assert(!plan.physicalFlightEnabled && !harvest.harvestAuthorized && !moisture.prescriptionCreated && !pests.summary.treatmentAuthorized)
  assert(!dry.physicalFlightEnabled && dry.status === 'dry-completed' && water.emittedAmount === 0)
  assert.equal(costs.status, 'complete')
  return {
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
    costs: { hectares: costs.requested / 10000, options: costs.results.map((c) => {
      assert(c.centsPerAcceptedUnit !== null, 'Demo costs require accepted hectares')
      return { name: c.name, perHa: c.centsPerAcceptedUnit, retries: c.retries }
    }) },
  }
}

if (import.meta.main) {
  const seed = await seedFarmDemo()
  await Bun.write('resources/functions/drone/agriculture/demo-seed.json', JSON.stringify(seed, null, 2).replace(/"grid": \[[\d,\s]+\]/g, grid => grid.replace(/\s+/g, '')) + '\n')
}
