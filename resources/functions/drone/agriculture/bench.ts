import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, mkdir, open, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { processApplication } from '../application/coverage'
import { simulateAerialApplication } from '../application/runtime'
import { registerRgbCampaign } from '../mapping/registered-rgb'
import { readMissionFile } from '../missions/files'
import { parseStrictJson } from '../shared/browser-files'
import { observeFarmingExecutable } from './farming-producer'
import { analyzeCanopy } from './canopy'
import { collectFarmingObservation, verifyFarmingCollection } from './farming-collection'
import { planFarmingObservation } from './farming-plan'
import { writeFencePhotos } from './fence-export'
import { harvestAssessment } from './harvest'
import { writeHarvestField } from './harvest-export'
import { analyzeHerd } from './herd'
import { writeHerdReview } from './herd-export'
import { scoutRegisteredMaps } from './pests-export'
import { startPiHealthAsync } from './pi-health'
import { compareScouting } from './scouting'

function requireCheck(condition: boolean) {
  if (!condition) throw new Error('Unexpected synthetic bench outcome')
}

/** Software qualification only. No telemetry, camera, controller, network or implement is opened. */
export async function runFarmBench(examples: string, directory: string, piHealth = false) {
  const monitor = piHealth ? await startPiHealthAsync() : undefined
  const input = (path: string) => readMissionFile(join(examples, path), { maxBytes: 262144, preserveBom: true })
  const plan = await planFarmingObservation(await input('farming-plan.json'))
  requireCheck(plan.status === 'planned' && !plan.physicalFlightEnabled && plan.plan.survey.lanes.length === 5)
  const harvest = await harvestAssessment(await input('harvest/plan.csv'), await input('harvest/samples.csv'), '2026-09-02T11:00:00Z',
    await input('harvest/review.csv'), await input('harvest/independent.csv'), await input('harvest/outcomes.csv'))
  const checks = compareScouting(harvest.survey, await input('harvest/checks.csv'))
  requireCheck(harvest.report.source === 'synthetic' && !harvest.report.harvestAuthorized && checks.falseAlarms === 1 && checks.misses === 1
    && checks.unknownCoverage === 2 && harvest.report.validation?.comparison.checksSha256 === checks.checksSha256)
  const canopy = analyzeCanopy(await input('canopy/visit-2.json'), await input('canopy/visit-1.json'))
  requireCheck(canopy.visit.evidence === 'synthetic' && canopy.repeat?.comparable === 10 && !canopy.prescriptionCreated)
  const herd = analyzeHerd(await input('herd/block.json'), await input('herd/occluded.json'), 1796631300000)
  requireCheck(herd.report.source === 'synthetic' && herd.summary.candidateCount === 2 && herd.summary.differenceFromExpected === null)
  await mkdir(directory, { mode: 0o700 })
  const parentHandle = await open(dirname(directory), constants.O_RDONLY | (constants.O_DIRECTORY ?? 0))
  try { await parentHandle.sync() }
  finally { await parentHandle.close() }
  const field = await writeHarvestField(join(directory, 'harvest'), harvest)
  const tracked = await writeHerdReview(join(directory, 'herd'), await input('herd/block.json'), await input('herd/complete.json'),
    1796631300000, await input('herd/history.json'))
  requireCheck(tracked.source === 'synthetic' && tracked.continued === 5 && tracked.persistentIsolationReviews === 2 && !tracked.identityAuthenticated)
  const fence = await writeFencePhotos(join(directory, 'fence'), await input('fence/route.json'), join(examples, 'fence/photos/campaign.json'), 1796631300000)
  requireCheck(fence.source === 'synthetic' && fence.extraction.images === 7 && fence.flaggedMm === 2000 && fence.unknownMm === 9000)
  const maps = join(directory, 'maps')
  const mapped = await registerRgbCampaign(join(examples, 'pests/route.json'), join(examples, 'registration/campaign.json'), maps)
  requireCheck(mapped.source === 'synthetic' && mapped.visits === 3 && mapped.images === 6 && !mapped.unknownPixels)
  await monitor?.mapped()
  const pests = await scoutRegisteredMaps(maps, mapped.manifestSha256, 1796518500000, join(directory, 'scouting'))
  requireCheck(pests.currentAlerts === 1 && pests.patches === 2 && !pests.treatmentAuthorized)
  const dry = simulateAerialApplication(parseStrictJson(await input('application-aerial-water.json')), { testMode: true, authorizeImplement: false })
  const water = processApplication(dry)
  requireCheck(dry.status === 'dry-completed' && water.emittedAmount === 0)
  const collection = join(directory, 'collection')
  const delivery = await collectFarmingObservation(await input('farming-collection.json'), collection)
  const verified = await verifyFarmingCollection(collection, delivery.attempt.manifestSha256)
  const { record } = verified
  requireCheck(record.synthetic && !record.dispatchPerformed && !record.physicalFlightEnabled && record.outcome.boardNeutral
    && record.outcome.status === 'completed' && record.outcome.captures > 0 && verified.verifiedDatasetFiles > 0
    && record.dataset.manifestSha256 === delivery.record.dataset.manifestSha256)
  const { sha256: executableSha256 } = await observeFarmingExecutable()
  const receipt = {
    kind: 'offline-farm-bench-v1', platform: process.platform, arch: process.arch, bun: Bun.version, standalone: Bun.isStandaloneExecutable,
    piHealth: await monitor?.finish(),
    executableSha256, synthetic: true, physicalFlightEnabled: false, hardwareVerified: false,
    lanes: plan.plan.survey.lanes.length, captures: record.outcome.captures, verifiedFiles: verified.verifiedDatasetFiles,
    attemptSha256: delivery.attempt.manifestSha256, datasetSha256: record.dataset.manifestSha256,
    mapSha256: mapped.manifestSha256, verifiedMapFiles: pests.registration.verifiedFiles, scoutingSha256: pests.manifestSha256, alerts: pests.currentAlerts,
    canopyPairs: canopy.repeat!.comparable, harvestChecks: checks.comparable, harvestSha256: field.manifestSha256, fenceFlaggedMm: fence.flaggedMm,
    fenceSha256: fence.manifestSha256, fencePhotos: fence.extraction.images, fenceUnknownMm: fence.unknownMm,
    heatCandidates: herd.summary.candidateCount, herdSha256: tracked.manifestSha256, continuedSignatures: tracked.continued,
    waterMode: dry.status, waterEmitted: water.emittedAmount,
  }
  const receiptPayload = JSON.stringify(receipt) + '\n'
  const receiptPath = join(directory, 'receipt.json')
  const pendingPath = join(directory, `.receipt.${randomUUID()}.pending`)
  let pendingWritten = false
  try {
    const fh = await open(pendingPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    pendingWritten = true
    try {
      await fh.writeFile(receiptPayload, 'utf8')
      await fh.sync()
    }
    finally { await fh.close() }
    const syncDir = async () => {
      const dir = await open(directory, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | constants.O_NOFOLLOW)
      try { await dir.sync() }
      finally { await dir.close() }
    }
    await link(pendingPath, receiptPath)
    await syncDir()
    await unlink(pendingPath)
    pendingWritten = false
    await syncDir()
  }
  finally {
    if (pendingWritten) await unlink(pendingPath).catch(() => {})
  }
  return receipt
}
