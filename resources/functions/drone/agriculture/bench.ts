import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { processApplication } from '../application/coverage'
import { simulateAerialApplication } from '../application/runtime'
import { registerRgbCampaign } from '../mapping/registered-rgb'
import { readMissionFile } from '../missions/files'
import { analyzeCanopy } from './canopy'
import { collectFarmingObservation, verifyFarmingCollection } from './farming-collection'
import { planFarmingObservation } from './farming-plan'
import { compareFence } from './fence'
import { reviewHarvest } from './harvest'
import { analyzeHerd } from './herd'
import { writePestReview } from './pests-export'
import { compareScouting } from './scouting'

function requireCheck(condition: boolean) {
  if (!condition) throw new Error('Unexpected synthetic bench outcome')
}

/** Software qualification only. No telemetry, camera, controller, network or implement is opened. */
export async function runFarmBench(examples: string, directory: string) {
  const input = (path: string) => readMissionFile(join(examples, path), { maxBytes: 262144, preserveBom: true })
  const plan = await planFarmingObservation(await input('farming-plan.json'))
  requireCheck(plan.status === 'planned' && !plan.physicalFlightEnabled && plan.plan.survey.lanes.length === 5)
  const harvest = reviewHarvest(await input('harvest/plan.csv'), await input('harvest/samples.csv'), '2026-09-02T11:00:00Z', await input('harvest/review.csv'))
  const checks = compareScouting(harvest.survey, await input('harvest/checks.csv'))
  requireCheck(harvest.source === 'synthetic' && !harvest.harvestAuthorized && checks.falseAlarms === 1 && checks.misses === 1 && checks.unknownCoverage === 2)
  const canopy = analyzeCanopy(await input('canopy/visit-2.json'), await input('canopy/visit-1.json'))
  requireCheck(canopy.visit.evidence === 'synthetic' && canopy.repeat?.comparable === 10 && !canopy.prescriptionCreated)
  const fence = compareFence(await input('fence/route.json'), await input('fence/prior.json'), await input('fence/today.json'), 1796631300000)
  requireCheck(fence.report.source === 'synthetic' && fence.summary.flaggedMm === 2000 && fence.summary.unknownMm === 9000)
  const herd = analyzeHerd(await input('herd/block.json'), await input('herd/occluded.json'), 1796631300000)
  requireCheck(herd.report.source === 'synthetic' && herd.summary.candidateCount === 2 && herd.summary.differenceFromExpected === null)
  await mkdir(directory, { mode: 0o700 })
  const maps = join(directory, 'maps')
  const mapped = await registerRgbCampaign(join(examples, 'pests/route.json'), join(examples, 'registration/campaign.json'), maps)
  requireCheck(mapped.source === 'synthetic' && mapped.visits === 3 && mapped.images === 6 && !mapped.unknownPixels)
  const pests = await writePestReview(join(directory, 'scouting'), await readMissionFile(join(maps, 'route.json')),
    await readMissionFile(join(maps, 'history.json')), 1796518500000)
  requireCheck(pests.currentAlerts === 1 && pests.patches === 2 && !pests.treatmentAuthorized)
  const dry = simulateAerialApplication(JSON.parse(await input('application-aerial-water.json')), { testMode: true, authorizeImplement: false })
  const water = processApplication(dry)
  requireCheck(dry.status === 'dry-completed' && water.emittedAmount === 0)
  const collection = join(directory, 'collection')
  const delivery = await collectFarmingObservation(await input('farming-collection.json'), collection)
  const verified = await verifyFarmingCollection(collection, delivery.attempt.manifestSha256)
  const { record } = verified
  requireCheck(record.synthetic && !record.dispatchPerformed && !record.physicalFlightEnabled && record.outcome.boardNeutral
    && record.outcome.status === 'completed' && record.outcome.captures > 0 && verified.verifiedDatasetFiles > 0
    && record.dataset.manifestSha256 === delivery.record.dataset.manifestSha256)
  const executableSha256 = createHash('sha256').update(await readFile(process.execPath)).digest('hex')
  const receipt = {
    kind: 'offline-farm-bench-v1', platform: process.platform, arch: process.arch, bun: Bun.version, standalone: Bun.isStandaloneExecutable,
    executableSha256, synthetic: true, physicalFlightEnabled: false, hardwareVerified: false,
    lanes: plan.plan.survey.lanes.length, captures: record.outcome.captures, verifiedFiles: verified.verifiedDatasetFiles,
    attemptSha256: delivery.attempt.manifestSha256, datasetSha256: record.dataset.manifestSha256,
    mapSha256: mapped.manifestSha256, scoutingSha256: pests.manifestSha256, alerts: pests.currentAlerts,
    canopyPairs: canopy.repeat!.comparable, harvestChecks: checks.comparable, fenceFlaggedMm: fence.summary.flaggedMm,
    heatCandidates: herd.summary.candidateCount, waterMode: dry.status, waterEmitted: water.emittedAmount,
  }
  await writeFile(join(directory, 'receipt.json'), JSON.stringify(receipt) + '\n', { flag: 'wx', mode: 0o600 })
  return receipt
}
