import { checkSurveyReplay } from './check-survey-replay'
import { samplingInputs } from './seed-scouting-review'
import { checkPracticeDepths, writePracticeObserver } from './check-practice-depths'
import { checkColourReplay } from './check-colour-replay'
import { checkFarmExit, farmCommandResult } from './farm-command-result'
import { reserveCamera, reserveCases, reserveField } from './field-reserve-fixture'
import { checkIndexReplay, indexReplayArgs } from './check-index-replay'
import assert from 'node:assert/strict'
import { boundedSurvey, shiftedSurvey } from './scouting-alignment-fixture'
import { runSpawnSync as spawnSync } from './lib/bounded-spawn'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ args: process.argv.slice(2), strict: true, allowPositionals: false, options: { help: { type: 'boolean', short: 'h' } } })
if (values.help) {
  console.log('Usage: bun scripts/qualify-farm-install.ts\nRuns the standalone farm CLI install qualification suite.')
  process.exit(0)
}

const root = mkdtempSync(join(tmpdir(), 'drone-install-'))
const binary = join(root, 'drone')
const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')
const example = (name: string) => resolve('examples', name)

function run(standalone: boolean, ...args: string[]) {
  return runExpecting(0, standalone, ...args)
}

function runExpecting(status: 0 | 2, standalone: boolean, ...args: string[]) {
  const start = performance.now()
  const result = spawnSync(standalone ? binary : './buddy', args, {
    cwd: standalone ? root : process.cwd(), encoding: 'utf8', timeout: 90000, maxBuffer: 16 * 1024 * 1024,
  })
  return farmCommandResult(standalone ? 'drone' : 'buddy', args[0]!, status, result, performance.now() - start)
}

function collection(standalone: boolean) {
  const target = join(root, standalone ? 'compiled' : 'source')
  const request = example('farming-collection.json')
  const delivery = run(standalone, 'farming:collect', request, target)
  const { record, attempt } = delivery
  assert.equal(delivery.kind, 'farming-synthetic-collection-delivery')
  assert.equal(record.source.sha256, hash(request))
  assert.equal(record.synthetic, true)
  assert.equal(record.outcome.status, 'completed')
  assert.equal(record.outcome.boardNeutral, true)
  assert(record.outcome.captures > 0 && record.layer.observedAreaM2 > 0)
  assert.equal(record.layer.parcels.length, 2)
  assert.equal(record.layer.cells.length, 256)
  assert.equal(record.physicalFlightEnabled, false)
  assert.equal(record.dispatchPerformed, false)
  assert.equal(record.physicalAgronomyVerified, false)
  assert.equal(attempt.manifestSha256, hash(join(target, 'attempt/manifest.json')))
  const producer = JSON.parse(readFileSync(join(target, 'attempt/producer.json'), 'utf8'))
  assert.equal(producer.process.standalone, standalone)
  assert.equal(producer.process.executable.sha256, hash(standalone ? binary : process.execPath))

  // Reprocess with the other entry point, using the digest from delivery.
  const replay = run(!standalone, 'farming:verify', target, attempt.manifestSha256, '--summary')
  assert.equal(replay.kind, 'farming-synthetic-collection-verification-summary')
  assert.equal(replay.producerAuthenticated, false)
  assert(replay.verifiedDatasetFiles > 0)
  assert.deepEqual(replay.attempt, attempt)
  const { fieldAreaM2, observedAreaM2 } = record.layer
  assert.deepEqual(replay.record, { ...record, layer: { fieldAreaM2, observedAreaM2 } })
  return { attempt: attempt.manifestSha256, dataset: record.dataset.manifestSha256, fieldAreaM2, observedAreaM2 }
}

try {
  copyFileSync(resolve('storage/runtime-build/cli/drone'), binary)
  // This pair straddles the reserve cutoff that used to split differently on macOS and ARM Linux.
  const camera = JSON.parse(readFileSync(example('field-camera.json'), 'utf8'))
  for (const [availableWh, end] of [[58.444738270638304, 'lane-9'], [58.44473827063832, 'lane-12']] as const) {
    const config = join(root, end + '.json')
    writeFileSync(config, JSON.stringify({ ...camera, headingDeg: 120, power: { ...camera.power, availableWh } }))
    const args = ['mapping:plan', '--sorties', '--config', config, '--field', example('field-plot.geojson'),
      '--series', example('survey-series.json')]
    const plan = run(false, ...args)
    assert.deepEqual(run(true, ...args), plan)
    assert.equal(plan.flights[0].lastLane, end)
    assert.equal(plan.flights[0].marginAboveReserveWh === 0, end === 'lane-12')
    assert.equal(plan.physicalFlightEnabled, false)
  }
  const fieldPath = join(root, 'reserve.geojson')
  writeFileSync(fieldPath, reserveField)
  for (const { availableWh, ends } of reserveCases) {
    const config = join(root, 'reserve.json')
    writeFileSync(config, JSON.stringify(reserveCamera(camera, availableWh)))
    const args = ['mapping:plan', '--sorties', '--config', config, '--field', fieldPath, '--series', example('survey-series.json')]
    const plan = run(false, ...args)
    assert.deepEqual(run(true, ...args), plan)
    assert.deepEqual(plan.flights.map((flight: { lastLane: string }) => flight.lastLane), ends)
  }
  const pilotFile = resolve('tests/fixtures/px4-source-export.txt')
  const pilot = runExpecting(2, false, 'telemetry:inspect-px4', pilotFile)
  assert.equal(pilot.source, 'keep-first')
  assert.equal(pilot.sha256, hash(pilotFile))
  assert.equal(pilot.pilotAuthorityVerified, false)
  assert.equal(pilot.physicalFlightEnabled, false)
  assert.deepEqual(pilot.usb, { autoStart: 1, mavlinkMode: 2, vehicleType: 2, telemetryVerified: false })
  assert.deepEqual(pilot.concerns, ['manual-source-is-not-rc-only', 'usb-waits-for-host-bytes'])
  assert.deepEqual(runExpecting(2, true, 'telemetry:inspect-px4', pilotFile), pilot)
  const imuFile = resolve('tests/fixtures/px4-imu.csv')
  const imu = run(false, 'telemetry:inspect-imu', imuFile)
  assert.equal(imu.sha256, hash(imuFile))
  assert.equal(imu.matchingRows, 3)
  assert.equal(imu.boardVerified, false)
  assert.equal(imu.physicalFlightEnabled, false)
  assert.deepEqual(run(true, 'telemetry:inspect-imu', imuFile), imu)
  const mag = resolve('tests/fixtures/px4-compass.csv')
  for (const [sku, status] of [['12040', 0], ['12093', 2]] as const) {
    const compass = runExpecting(status, false, 'telemetry:inspect-compass', mag, sku)
    assert.equal(compass.sha256, hash(mag))
    assert.equal(compass.matchingIds, status === 0 ? 3 : 0)
    assert.equal(compass.physicalFlightEnabled, false)
    assert.deepEqual(runExpecting(status, true, 'telemetry:inspect-compass', mag, sku), compass)
  }
  const position = resolve('tests/fixtures/px4-position.csv')
  for (const [budget, status] of [['2500', 0], ['2499', 2]] as const) {
    const timing = runExpecting(status, false, 'telemetry:inspect-position', position, budget)
    assert.equal(timing.sha256, hash(position))
    assert.equal(timing.sampleToPublication.maxObservedUs, 2500)
    assert.equal(timing.flaggedRows, status === 0 ? 0 : 1)
    assert.equal(timing.sourceAgeUpperBoundMs, null)
    assert.equal(timing.positionHealthy, false)
    assert.equal(timing.physicalCommands, false)
    assert.deepEqual(runExpecting(status, true, 'telemetry:inspect-position', position, budget), timing)
  }
  function rollingSurvey(standalone: boolean) {
    const output = join(root, standalone ? 'rolling-compiled' : 'rolling-source')
    const result = run(standalone, 'mapping:simulate', '--readout-us', '12000', '--output', output)
    assert.equal(result.quality.renderer.readoutUs, 12000)
    assert.equal(result.quality.renderer.rollingShutterModeled, true)
    const manifest = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'))
    assert.deepEqual(manifest.renderer, result.quality.renderer)
    assert.equal(manifest.images.length, 32)
    for (const image of manifest.images) {
      assert.equal(image.readoutUs, 12000)
      assert.equal(hash(join(output, 'images', image.filename)), image.sha256)
    }
    return hash(join(output, 'manifest.json'))
  }
  assert.equal(rollingSurvey(true), rollingSurvey(false))
  function splitSurvey(standalone: boolean) {
    const output = join(root, standalone ? 'campaign-compiled' : 'campaign-source')
    const result = run(standalone, 'mapping:simulate', '--sorties', '--config', example('survey-two-packs.json'), '--output', output)
    assert.equal(result.flightsCompleted, true)
    assert.equal(result.physicalFlightEnabled, false)
    assert.equal(result.captures, 32)
    assert.equal(result.coverage.overlappingSamples, 4096)
    assert.equal(result.map.multiple, 4096)
    assert.equal(result.map.files.length, 6)
    const edges = JSON.parse(readFileSync(join(output, 'map-edges.geojson'), 'utf8'))
    assert.equal(edges.features.length, 128)
    assert.equal(result.map.edge.samples, edges.features.length)
    assert.deepEqual(JSON.parse(readFileSync(join(output, 'map-gaps.geojson'), 'utf8')), { type: 'FeatureCollection', features: [] })
    for (const file of result.map.files) assert.equal(hash(join(output, file.path)), file.sha256)
    assert.equal(result.flights.length, 2)
    for (const flight of result.flights) {
      assert.equal(flight.boardNeutral, true)
      assert.equal(hash(join(output, flight.evidence.path)), flight.evidence.sha256)
    }
    assert.equal(hash(join(output, 'manifest.json')), result.dataset.manifestSha256)
    return result.dataset.manifestSha256
  }
  assert.equal(splitSurvey(true), splitSurvey(false))
  const surveyReplay = checkSurveyReplay(join(root, 'survey-source'), resolve('examples'), (...args) => run(false, ...args))
  assert.deepEqual(checkSurveyReplay(join(root, 'survey-compiled'), resolve('examples'), (...args) => run(true, ...args)), surveyReplay)
  const rehearsal = join(root, 'rehearsal.json')
  const settings = JSON.parse(readFileSync(example('field-simulation.json'), 'utf8'))
  writeFileSync(rehearsal, JSON.stringify({ ...settings, simulatorSplit: true }))
  const rehearse = ['mapping:simulate', '--sorties', '--seconds', '120', '--field', example('field-simulation.geojson'), '--config', rehearsal]
  const combined = run(false, ...rehearse)
  assert.deepEqual(run(true, ...rehearse), combined)
  assert.equal(combined.flightsCompleted, true)
  assert.equal(combined.physicalFlightEnabled, false)
  assert.equal(combined.plannedFlights, 2)
  assert.equal(combined.captures, 138)
  assert.equal(combined.map.multiple, 4096)
  const issued = run(false, 'farming:practice', resolve('examples'), join(root, 'practice-source'))
  assert.equal(issued.files, 14)
  assert.deepEqual(issued, run(true, 'farming:practice', resolve('examples'), join(root, 'practice-compiled')))
  const readyKit = run(false, 'farming:practice', resolve('examples'), join(root, 'ready-source'), '--review')
  assert.equal(readyKit.files, 20)
  assert.equal(readyKit.profile, 'grower-review-v2')
  assert.deepEqual(readyKit, run(true, 'farming:practice', resolve('examples'), join(root, 'ready-compiled'), '--review'))
  const sampler = run(false, 'farming:practice', resolve('examples'), join(root, 'sampler-source'), '--moisture')
  assert.equal(sampler.profile, 'grower-moisture-v1')
  assert.equal(sampler.files, 2)
  assert.deepEqual(sampler, run(true, 'farming:practice', resolve('examples'), join(root, 'sampler-compiled'), '--moisture'))
  const walkthrough = join(root, 'walkthrough.json')
  writeFileSync(walkthrough, JSON.stringify({
    profile: 'grower-walkthrough-v1', revision: 'a'.repeat(40), mode: 'rehearsal', consent: true, disposition: 'not-asked',
    steps: [{ task: 'mapping', durationMs: 15000, result: 'completed', requests: 1, hints: 1, corrections: 0, confusion: 'navigation' }],
  }))
  const practice = runExpecting(2, false, 'farming:trial', walkthrough)
  assert.deepEqual(practice, runExpecting(2, true, 'farming:trial', walkthrough))
  assert.equal(practice.unassisted, 0)
  assert.equal(practice.fieldAcceptanceVerified, false)
  const sessions = join(root, 'sessions')
  mkdirSync(sessions)
  copyFileSync(walkthrough, join(sessions, 'first.json'))
  writeFileSync(join(sessions, 'second.json'), readFileSync(walkthrough, 'utf8').replace('15000', '17000'))
  const group = runExpecting(2, false, 'farming:trial', sessions, '--group')
  assert.deepEqual(group, runExpecting(2, true, 'farming:trial', sessions, '--group'))
  assert.equal(group.partial, 2)
  const groundReport = join(root, 'ground-observer.json')
  writePracticeObserver(groundReport, 'b'.repeat(40))
  const kit = join(root, 'practice-compiled')
  const practiceDepths = checkPracticeDepths(join(root, 'depth-check'), kit, join(root, 'ready-compiled'),
    example('herd/marks.json'), groundReport, (exit, ...args) => {
      const report = runExpecting(exit, true, ...args)
      assert.deepEqual(report, runExpecting(exit, false, ...args))
      return report
    })
  copyFileSync(join(kit, 'fence/checks.csv'), join(root, 'fence.csv'))
  const repeatedAnimal = JSON.parse(readFileSync(example('herd/marks.json'), 'utf8'))
  repeatedAnimal.marks[4] = { x: 149, y: 120 }
  writeFileSync(join(root, 'herd-marks.json'), JSON.stringify(repeatedAnimal))
  const groundArgs = ['farming:trial', groundReport, '--kit', kit, '--returns', root]
  const groundCheck = runExpecting(2, true, ...groundArgs)
  assert.deepEqual(groundCheck, runExpecting(2, false, ...groundArgs))
  assert.equal(groundCheck.completed, 5)
  assert.deepEqual(groundCheck.returns.results[2].differences, ['multiple-northwest', 'missing-southwest'])
  assert.equal(groundCheck.returns.allFilesMatch, false)
  assert.deepEqual(groundCheck.returns.results[1].differences, ['span-01', 'span-02'])
  const groundSessions = join(root, 'ground-sessions'), downloads = join(root, 'ground-downloads')
  mkdirSync(groundSessions)
  copyFileSync(groundReport, join(groundSessions, 'a.json'))
  const declined = JSON.parse(readFileSync(groundReport, 'utf8'))
  declined.disposition = 'would-decline'
  writeFileSync(join(groundSessions, 'b.json'), JSON.stringify(declined))
  mkdirSync(join(downloads, 'a'), { recursive: true })
  mkdirSync(join(downloads, 'b'))
  copyFileSync(join(root, 'fence.csv'), join(downloads, 'a/fence.csv'))
  const groupArgs = ['farming:trial', groundSessions, '--group', '--kit', kit, '--returns', downloads]
  const pairedGroup = runExpecting(2, true, ...groupArgs)
  assert.deepEqual(pairedGroup, runExpecting(2, false, ...groupArgs))
  assert.equal(pairedGroup.complete, true)
  assert.equal(pairedGroup.responses['would-decline'], 1)
  assert.equal(pairedGroup.returns.sessionsWithAllFilesMatched, 0)
  assert.equal(pairedGroup.returns.files[1].different, 1)
  assert.equal(pairedGroup.returns.files[1].missing, 1)
  assert.equal(pairedGroup.returns.tasks[1].completedWithoutMatch, 2)
  if (process.platform !== 'linux' || process.arch !== 'arm64' || !existsSync('/proc/device-tree/model')) {
    for (const command of ['./buddy', binary]) {
      const target = join(root, 'unsupported-pi')
      const start = performance.now()
      const probe = spawnSync(command, ['farming:bench', resolve('examples'), target, '--pi-health'], { encoding: 'utf8', timeout: 30000 })
      checkFarmExit(command === binary ? 'drone' : 'buddy', 'farming:bench', 1, probe, performance.now() - start)
      assert.equal(probe.stdout, '')
      assert.match(probe.stderr, /Pi bench failed/)
      assert.equal(existsSync(target), false)
    }
  }
  const plan = run(false, 'farming:plan', example('farming-plan.json'))
  assert.equal(plan.status, 'planned')
  assert.equal(plan.physicalFlightEnabled, false)
  assert.equal(plan.plan.survey.lanes.length, 5)
  assert.deepEqual(run(true, 'farming:plan', example('farming-plan.json')), plan)
  const photos = ['mapping:photo-checks', ...['cameras.txt', 'images.txt', 'survey.json'].map(file => example('photo-checks/' + file))]
  const photoReport = runExpecting(2, false, ...photos)
  assert.deepEqual(runExpecting(2, true, ...photos), photoReport)
  assert.equal(photoReport.status, 'exceeds')
  assert.equal(photoReport.heldOut.residuals[1].exceedsElevation, true)
  assert.equal(photoReport.physicalAccuracyVerified, false)
  const checkArgs = ['mapping:checkpoints', example('field-map/field.asc'), example('field-map/metadata.json'), example('field-map/checkpoints.json'), '--format', 'asc']
  const elevations = run(false, ...checkArgs)
  assert.deepEqual(run(true, ...checkArgs), elevations)
  assert.equal(elevations.evidence, 'synthetic')
  assert.equal(elevations.physicalAccuracyVerified, false)
  assert.equal(elevations.counts.within, 4)
  assert.equal(elevations.rmseM, 0.09375)
  const terrainArgs = ['mapping:depressions', example('terrain/field.asc'), example('terrain/metadata.json'), example('terrain/checkpoints.json'), '--format', 'asc', '--map']
  const sourceMap = join(root, 'source.svg'), compiledMap = join(root, 'compiled.svg')
  const partial = runExpecting(2, false, ...terrainArgs, sourceMap)
  assert.deepEqual(runExpecting(2, true, ...terrainArgs, compiledMap), partial)
  assert.equal(partial.status, 'partial')
  assert.equal(partial.terrain.depressionAreaM2, 24)
  assert.equal(partial.terrain.unresolved, 8)
  assert.equal(partial.mapSha256, hash(sourceMap))
  assert.equal(partial.mapSha256, hash(compiledMap))
  const ledger = example('farming-costs.csv')
  const costs = run(false, 'farming:costs', ledger)
  assert.deepEqual(run(true, 'farming:costs', ledger), costs)
  assert.equal(costs.sourceSha256, hash(ledger))
  assert.equal(costs.evidence, 'synthetic')
  assert.deepEqual(costs.results.map((entry: { centsPerAcceptedUnit: number }) => entry.centsPerAcceptedUnit), [4060, 6795, 3080])
  assert.equal(costs.growerAcceptanceVerified, false)
  assert.deepEqual(costs.purchaseLimits.map((limit: { seasonalMaxEachCents: number }) => limit.seasonalMaxEachCents), [70800, 35700])
  const crewArgs = ['farming:costs', ledger, '--crew', example('farming-crew.csv')]
  const timedCosts = run(false, ...crewArgs)
  assert.deepEqual(run(true, ...crewArgs), timedCosts)
  assert.equal(timedCosts.crew.options[0].rejectedMinutes, 40)
  assert.equal(timedCosts.crew.options[0].activeMinutes, 125)
  const sharedLedger = example('farming-shared-costs.csv')
  const shared = run(false, 'farming:costs', sharedLedger)
  assert.deepEqual(run(true, 'farming:costs', sharedLedger), shared)
  assert.equal(shared.sourceSha256, hash(sharedLedger))
  assert.equal(shared.evidence, 'forecast')
  assert.deepEqual(shared.results.map((entry: { seasonalCents: number }) => entry.seasonalCents), [79234, 79710, 85710, 211139, 83200])
  const fenceLedger = example('farming-fence-costs.csv')
  const fenceCosts = runExpecting(2, false, 'farming:costs', fenceLedger)
  assert.deepEqual(runExpecting(2, true, 'farming:costs', fenceLedger), fenceCosts)
  assert.equal(fenceCosts.rateUnit, 'km')
  assert.equal(fenceCosts.results[0].unresolved, 500)
  assert.deepEqual(fenceCosts.purchaseLimits, [])
  assert.equal(fenceCosts.results[0].centsPerAcceptedUnit, 24467)
  const canopyArgs = ['farming:canopy', example('canopy/visit-2.json'), '--previous', example('canopy/visit-1.json'), '--map']
  const canopyA = join(root, 'source-canopy.svg'), canopyB = join(root, 'compiled-canopy.svg')
  const canopy = runExpecting(2, false, ...canopyArgs, canopyA)
  assert.deepEqual(runExpecting(2, true, ...canopyArgs, canopyB), canopy)
  assert.equal(canopy.status, 'partial')
  assert.equal(canopy.repeat.comparable, 10)
  assert.equal(canopy.inspectionPoints.length, 2)
  assert.equal(canopy.outsideReferences, 3)
  assert.equal(canopy.mapSha256, hash(canopyA))
  assert.equal(canopy.mapSha256, hash(canopyB))
  assert.equal(canopy.prescriptionCreated, false)
  const soilArgs = ['farming:canopy', example('canopy/before.json'), '--soil-plan', example('canopy/soil-plan.json')]
  const blindSoil = join(root, 'blind-soil')
  const planned = run(false, ...soilArgs, '--walk', blindSoil)
  assert.equal(planned.soil.status, 'planned')
  const soilChecks = [...soilArgs, '--soil-checks', example('canopy/soil-checks.json'), '--walk']
  const soilA = join(root, 'soil-source'), soilB = join(root, 'soil-compiled')
  const soilResult = runExpecting(2, false, ...soilChecks, soilA)
  assert.deepEqual(runExpecting(2, true, ...soilChecks, soilB), soilResult)
  assert.equal(soilResult.soil.comparison.comparable, 4)
  assert.equal(soilResult.soil.comparison.misses, 1)
  assert.equal(soilResult.soil.comparison.falseAlarms, 1)
  for (const folder of [soilA, soilB]) {
    assert.equal(hash(join(folder, 'manifest.json')), soilResult.walk.manifestSha256)
    for (const name of ['locations.geojson', 'soil.template.json', 'soil-walk.json'])
      assert.equal(hash(join(blindSoil, 'blind', name)), hash(join(folder, 'blind', name)))
    assert.deepEqual(JSON.parse(readFileSync(join(folder, 'soil.json'), 'utf8')), soilResult.soil)
  }
  const walkInput = example('canopy/before.json')
  const walkA = join(root, 'walk-source'), walkB = join(root, 'walk-compiled')
  const walkReport = run(false, 'farming:canopy', walkInput, '--walk', walkA)
  assert.deepEqual(run(true, 'farming:canopy', walkInput, '--walk', walkB), walkReport)
  assert.equal(walkReport.walk.currentPoints, 2)
  for (const folder of [walkA, walkB]) {
    assert.equal(hash(join(folder, 'manifest.json')), walkReport.walk.manifestSha256)
    const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'))
    assert.equal(manifest.files.length, 2)
    for (const entry of manifest.files) assert.equal(entry.sha256, hash(join(folder, entry.path)))
  }
  const form = JSON.parse(readFileSync(join(walkB, 'checks.template.json'), 'utf8'))
  const readings = JSON.parse(readFileSync(example('canopy/maintenance.json'), 'utf8'))
  assert.equal(form.previousSha256, hash(walkInput))
  assert.equal(form.checks.length, 2)
  for (const row of form.checks) {
    assert.equal(row.soilWaterFraction, null)
    const measurement = readings.checks.find((check: { peakIndex: number }) => check.peakIndex === row.peakIndex)
    assert(measurement)
    Object.assign(row, measurement, { id: row.id })
  }
  const filled = join(root, 'field-checks.json')
  writeFileSync(filled, JSON.stringify(form))
  const maintenanceArgs = ['farming:canopy', example('canopy/after.json'), '--previous', walkInput, '--maintenance', filled, '--walk']
  const inspected = runExpecting(2, false, ...maintenanceArgs, join(root, 'repeat-source'))
  assert.deepEqual(runExpecting(2, true, ...maintenanceArgs, join(root, 'repeat-compiled')), inspected)
  assert.equal(inspected.walk.currentPoints, 1)
  assert.equal(inspected.walk.previousSites, 2)
  assert.equal(inspected.repeat.maintenance.sourceSha256, hash(filled))
  assert.equal(inspected.repeat.maintenance.sites[0].trend, 'lower')
  assert.equal(inspected.repeat.maintenance.pendingRepairs, 1)
  assert.equal(inspected.repairVerified, false)
  const cattleArgs = ['farming:herd-boxes', example('herd/labels.csv'), example('herd/predictions.csv')]
  const cattle = run(false, ...cattleArgs)
  assert.deepEqual(run(true, ...cattleArgs), cattle)
  assert.deepEqual(cattle.images[0].iou50.predictionByLabel, [1, 0])
  assert.equal(cattle.total.suggestionsOnZeroLabelFrames, 1)
  for (const name of ['complete', 'occluded']) {
    const herdArgs = ['farming:herd', example('herd/block.json'), example('herd/' + name + '.json'), '1796631300000']
    const a = join(root, 'source-herd-' + name), b = join(root, 'compiled-herd-' + name)
    const full = name === 'complete'
    const screen = runExpecting(full ? 0 : 2, false, ...herdArgs, a)
    assert.deepEqual(runExpecting(full ? 0 : 2, true, ...herdArgs, b), screen)
    assert.equal(screen.candidateCount, full ? 5 : 2)
    assert.equal(screen.overlapCells, 160)
    assert.equal(screen.differenceFromExpected, full ? 0 : null)
    assert.equal(screen.unseenCells, full ? 0 : 18)
    assert.equal(screen.physicalAnimalVerified, false)
    for (const folder of [a, b]) {
      assert.equal(screen.manifestSha256, hash(join(folder, 'manifest.json')))
      const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'))
      assert.equal(manifest.files.length, 6)
      for (const entry of manifest.files) assert.equal(entry.sha256, hash(join(folder, entry.path)))
    }
  }
  const tracking = ['farming:herd', example('herd/block.json'), example('herd/complete.json'), '1796631300000']
  const reference = example('herd/reference.json')
  const audit = run(false, ...tracking, join(root, 'source-reference'), '--reference', reference)
  assert.deepEqual(run(true, ...tracking, join(root, 'compiled-reference'), '--reference', reference), audit)
  assert.equal(audit.differenceFromExpected, 0)
  assert.deepEqual(audit.comparison.scores, { matched: 4, falsePositives: 1, missed: 1, precision: 0.8, recall: 0.8 })
  const view = ['--view', example('herd/view.json'), '--reference', example('herd/marks.json')]
  const phoneReview = run(false, ...tracking, join(root, 'source-herd-phone'), ...view)
  assert.deepEqual(run(true, ...tracking, join(root, 'compiled-herd-phone'), ...view), phoneReview)
  assert.deepEqual(phoneReview.comparison.scores, audit.comparison.scores)
  assert.equal(hash(join(root, 'source-herd-phone/comparison.svg')), hash(join(root, 'compiled-herd-phone/comparison.svg')))
  const trackA = join(root, 'source-history'), trackB = join(root, 'compiled-history')
  const historyFile = example('herd/history.json')
  const tracks = run(false, ...tracking, trackA, '--history', historyFile)
  assert.deepEqual(run(true, ...tracking, trackB, '--history', historyFile), tracks)
  assert.equal(tracks.continued, 5)
  assert.equal(tracks.persistentIsolationReviews, 2)
  assert.equal(tracks.identityAuthenticated, false)
  for (const folder of [trackA, trackB]) {
    assert.equal(tracks.manifestSha256, hash(join(folder, 'manifest.json')))
    const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'))
    assert.equal(manifest.files.length, 7)
    for (const entry of manifest.files) assert.equal(entry.sha256, hash(join(folder, entry.path)))
  }
  const indexArgs = ['agriculture:index', example('index-map/input.json')]
  const roots = ['farming:roots', example('roots/plan.json')]
  const rootChecks = ['--checks', example('roots/checks'), '--as-of', '1796641500000']
  const soilProfile = runExpecting(2, false, ...roots, join(root, 'profile-source'), ...rootChecks)
  assert.equal(soilProfile.review, 1)
  assert.equal(soilProfile.unresolved, 2)
  assert.deepEqual(soilProfile, runExpecting(2, true, ...roots, join(root, 'profile-cli'), ...rootChecks))
  const colorado = ['farming:roots', example('roots/colorado/plan.json')]
  const layers = ['--checks', example('roots/colorado/checks'), '--as-of', '1343131200000']
  const coloradoReview = run(false, ...colorado, join(root, 'colorado-source'), ...layers)
  assert.deepEqual(coloradoReview, run(true, ...colorado, join(root, 'colorado-cli'), ...layers))
  const profile = JSON.parse(readFileSync(join(root, 'colorado-cli/review.json'), 'utf8'))
  assert.deepEqual(profile.sites[0].interval, { lowMm: 24.9, highMm: 24.9 })
  assert.equal(profile.sites[0].contributions[0].excess.lowMm, 2.55)
  assert.equal(profile.sites[0].contributions[3].depletion.highMm, 17.1)
  assert.equal(profile.prescriptionCreated, false)
  const indexMap = run(false, ...indexArgs, join(root, 'index-source'))
  assert.deepEqual(indexMap, run(true, ...indexArgs, join(root, 'index-compiled')))
  assert.equal(indexMap.observed, 8)
  assert.equal(indexMap.mean, 0.28125)
  assert.equal(indexMap.blocks, undefined)
  function replayIndex(standalone: boolean) {
    const target = join(root, standalone ? 'change-compiled' : 'change-source')
    return checkIndexReplay(target, runExpecting(2, standalone, ...indexReplayArgs(resolve('examples'), target)))
  }
  const indexReplay = replayIndex(false)
  assert.deepEqual(replayIndex(true), indexReplay)
  const tiles = run(false, ...indexArgs, join(root, 'block-source'), '--blocks', '2')
  assert.deepEqual(tiles, run(true, ...indexArgs, join(root, 'block-compiled'), '--blocks', '2'))
  assert.deepEqual(tiles.blocks, { pixels: 2, rows: 1, columns: 2, complete: 2, partial: 0, missing: 0 })
  for (const name of ['blocks.svg', 'blocks.geojson']) {
    const file = tiles.files.find((entry: { path: string }) => entry.path === name)
    assert.equal(file.sha256, hash(join(root, 'block-compiled', name)))
  }
  const mixed = join(root, 'mixed')
  mkdirSync(mixed)
  await samplingInputs(mixed, 3, 'mixed')
  const replayColour = (standalone: boolean) => {
    const destination = join(root, standalone ? 'colour-compiled' : 'colour-source')
    mkdirSync(destination)
    return checkColourReplay(mixed, destination, (...args) => runExpecting(2, standalone, ...args))
  }
  const colourReplay = replayColour(false)
  assert.deepEqual(replayColour(true), colourReplay)
  const registrationArgs = ['mapping:register', example('pests/route.json'), example('registration/campaign.json')]
  const registeredA = join(root, 'registered-source'), registeredB = join(root, 'registered-compiled')
  const maps = run(false, ...registrationArgs, registeredA)
  assert.deepEqual(run(true, ...registrationArgs, registeredB), maps)
  assert.equal(maps.images, 6)
  assert.equal(maps.checkpoints.observations, 18)
  assert.equal(maps.checkpoints.repeatedLocations, 6)
  assert.equal(maps.checkpoints.largestShift.distanceMm, 0)
  assert.equal(maps.unknownPixels, 0)
  assert.equal(maps.physicalAccuracyVerified, false)
  for (const folder of [registeredA, registeredB]) {
    assert.equal(maps.manifestSha256, hash(join(folder, 'manifest.json')))
    const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'))
    assert.equal(manifest.files.length, 21)
    for (const entry of manifest.files) assert.equal(entry.sha256, hash(join(folder, entry.path)))
  }
  const joinMaps = join(root, 'registered-joins')
  const marked = run(true, 'mapping:register', example('pests/route.json'), example('registration/joins.json'), joinMaps)
  for (const [visit, expected] of [['visit-0', 0], ['visit-1', 2], ['visit-2', 2]] as const) {
    const args = ['mapping:joins', joinMaps, marked.manifestSha256, visit, '3000']
    const review = runExpecting(expected, true, ...args)
    assert.deepEqual(runExpecting(expected, false, ...args), review)
    assert.equal(review.joins.edges, 34)
    assert.equal(review.joins.beyondReach, visit === 'visit-2' ? 34 : 0)
    assert.equal(review.joins.pairsOverTolerance, visit === 'visit-1' ? 1 : 0)
  }
  const mapReceipt = run(true, 'mapping:verify', registeredA, maps.manifestSha256)
  assert.deepEqual(mapReceipt, run(false, 'mapping:verify', registeredB, maps.manifestSha256))
  assert.equal(mapReceipt.verifiedFiles, 21)
  for (const standalone of [false, true]) {
    const detailed = run(standalone, 'mapping:verify', registeredA, maps.manifestSha256, '--checkpoints')
    assert.deepEqual(detailed, { ...mapReceipt, checkpoints: maps.checkpoints })
  }
  const traceArgs = [maps.manifestSha256, 'visit-2', '19', '10']
  const trace = run(false, 'mapping:trace', registeredA, ...traceArgs, join(root, 'trace-source'))
  assert.deepEqual(trace, run(true, 'mapping:trace', registeredB, ...traceArgs, join(root, 'trace-compiled')))
  assert.equal(trace.point.sample, 'cell-42')
  assert.equal(trace.point.photo.captureId, 'frame-2-0')
  assert.equal(trace.previewSha256, hash(join(root, 'trace-compiled/trace.svg')))
  const cell = run(false, 'mapping:trace-cell', registeredA, maps.manifestSha256, 'cell-42', join(root, 'cell-source'))
  const cellDir = join(root, 'cell-compiled')
  assert.deepEqual(run(true, 'mapping:trace-cell', registeredB, maps.manifestSha256, 'cell-42', cellDir), cell)
  assert.equal(cell.partial, false)
  assert.equal(cell.treatmentAuthorized, false)
  assert.equal(cell.manifestSha256, hash(join(cellDir, 'manifest.json')))
  const inspection = JSON.parse(readFileSync(join(cellDir, 'manifest.json'), 'utf8'))
  assert.equal(inspection.frames.length, 4)
  assert.equal(hash(join(cellDir, 'samples.csv')), inspection.samplesSha256)
  assert.equal(hash(join(cellDir, 'cell.svg')), inspection.previewSha256)
  for (const frame of inspection.frames) assert.equal(hash(join(cellDir, 'images', frame.captureId + '.png')), frame.imageSha256)
  const fromPhotos = run(true, 'farming:scout', registeredA, maps.manifestSha256, '1796518500000', join(root, 'from-photos'))
  assert.deepEqual(fromPhotos, run(false, 'farming:scout', registeredB, maps.manifestSha256, '1796518500000', join(root, 'source-from-photos')))
  assert.deepEqual(fromPhotos.registration, mapReceipt)
  assert.equal(fromPhotos.currentAlerts, 1)
  assert.equal(fromPhotos.patches, 2)
  const offsetMaps = join(root, 'offset-maps')
  const offset = run(true, 'mapping:register', ...shiftedSurvey(join(root, 'offset-input')), offsetMaps)
  const withheld = runExpecting(2, true, 'farming:scout', offsetMaps, offset.manifestSha256, '1796518500000', join(root, 'offset-output'))
  assert.equal(withheld.alignment.checks[1].reason, 'landmark-shift')
  assert.equal(withheld.unknownCells, 96)
  assert.equal(withheld.currentAlerts, 0)
  const localMaps = join(root, 'local-maps')
  const local = run(true, 'mapping:register', ...boundedSurvey(join(root, 'local-input')), localMaps)
  assert.equal(local.unknownPixels, 0)
  const localArgs = ['farming:scout', localMaps, local.manifestSha256, '1796518500000']
  const partialScout = runExpecting(2, true, ...localArgs, join(root, 'local-compiled'))
  assert.deepEqual(partialScout, runExpecting(2, false, ...localArgs, join(root, 'local-source')))
  assert.equal(partialScout.alignment.outsideReach, 9)
  assert.equal(partialScout.unknownCells, 9)
  assert.equal(partialScout.alignment.withinReach[95], '0')
  const handoff = join(root, 'from-photos/blind')
  const points = JSON.parse(readFileSync(join(handoff, 'locations.geojson'), 'utf8'))
  assert.equal(points.type, 'FeatureCollection')
  assert.equal(points.features.length, 96)
  assert.deepEqual(points.features[0].geometry.coordinates, [-116.999994377, 37.046217969])
  assert.deepEqual(points.features[95].geometry.coordinates, [-116.999870674, 37.046154868])
  const blankGrid = readFileSync(join(handoff, 'checks.csv'), 'utf8')
  const returned = join(root, 'returned.csv')
  writeFileSync(returned, blankGrid.replace('cell-0,unchecked', 'cell-0,present').replace('cell-26,unchecked', 'cell-26,absent'))
  const ground = run(true, 'farming:compare', join(root, 'source-from-photos/survey.csv'), returned)
  assert.equal(ground.surveySha256, fromPhotos.surveySha256)
  assert.equal(ground.misses, 1)
  assert.equal(ground.falseAlarms, 1)
  assert.equal(ground.unchecked, 94)
  const pestArgs = ['farming:pests', example('pests/route.json'), example('pests/history.json'), '1796518500000']
  const pestA = join(root, 'source-pests'), pestB = join(root, 'compiled-pests')
  const pest = run(false, ...pestArgs, pestA, '--review', example('pests/review.json'))
  assert.deepEqual(run(true, ...pestArgs, pestB, '--review', example('pests/review.json')), pest)
  assert.equal(pest.currentAlerts, 1)
  assert.equal(pest.pending, 0)
  assert.equal(pest.treatmentAuthorized, false)
  for (const folder of [pestA, pestB]) {
    assert.equal(pest.manifestSha256, hash(join(folder, 'manifest.json')))
    const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'))
    assert.equal(manifest.files.length, 6)
    for (const entry of manifest.files) assert.equal(entry.sha256, hash(join(folder, entry.path)))
  }
  const pestSheet = join(root, 'pest-worksheet.csv')
  const pestReceipt = run(true, 'farming:worksheet', join(pestA, 'survey.csv'), pestSheet)
  assert.equal(pestReceipt.surveySha256, pest.surveySha256)
  assert.equal(pestReceipt.samples, 96)
  const fenceArgs = ['farming:fence', example('fence/route.json'), example('fence/prior.json'), example('fence/today.json'), '1796631300000']
  const photoArgs = ['farming:fence-photos', example('fence/route.json'), example('fence/photos/campaign.json'), '1796631300000']
  const photoA = join(root, 'rail-source'), photoB = join(root, 'rail-compiled')
  const rail = runExpecting(2, false, ...photoArgs, photoA)
  assert.deepEqual(runExpecting(2, true, ...photoArgs, photoB), rail)
  assert.equal(rail.extraction.images, 7)
  assert.equal(rail.unknownMm, 9000)
  assert.equal(rail.flaggedMm, 2000)
  assert.equal(rail.damageVerified, false)
  const railReplay = runExpecting(2, true, 'farming:fence-photos', join(photoA, 'route.json'), join(photoA, 'photos/campaign.json'),
    '1796631300000', join(root, 'rail-replay'))
  assert.deepEqual(railReplay, rail)
  for (const folder of [photoA, photoB]) {
    assert.equal(rail.manifestSha256, hash(join(folder, 'manifest.json')))
    const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'))
    assert.equal(manifest.files.length, 18)
    for (const entry of manifest.files) assert.equal(entry.sha256, hash(join(folder, entry.path)))
  }
  const fenceA = join(root, 'source-fence'), fenceB = join(root, 'compiled-fence')
  const review = example('fence/review.json')
  const patrol = runExpecting(2, false, ...fenceArgs, fenceA, '--review', review)
  assert.deepEqual(runExpecting(2, true, ...fenceArgs, fenceB, '--review', review), patrol)
  assert.equal(patrol.unknownMm, 9000)
  assert.equal(patrol.flaggedMm, 2000)
  assert.equal(patrol.decisions, 3)
  const measureArgs = [example('fence/ground-checks.csv'), '--fence-manifest-sha256', patrol.manifestSha256]
  const measuredRail = runExpecting(2, false, 'farming:compare', join(fenceA, 'survey.csv'), ...measureArgs)
  assert.deepEqual(measuredRail.measured, { gaps: 4, measuredMm: 8225, lossMm: 50, stableMm: 175, unknownMm: 8000 })
  assert.deepEqual(measuredRail.gapReview, {
    minSpanMm: 1000,
    shorter: { fullyFlagged: 0, partlyFlagged: 1, stable: 2, unknown: 0 },
    atLeastMinimum: { fullyFlagged: 0, partlyFlagged: 0, stable: 0, unknown: 1 },
    longestStable: { sample: 'span-01', fromMm: 5000, toMm: 5100, lengthMm: 100 },
  })
  assert.deepEqual(runExpecting(2, true, 'farming:compare', join(fenceB, 'survey.csv'), ...measureArgs), measuredRail)
  assert.equal(patrol.damageVerified, false)
  for (const folder of [fenceA, fenceB]) {
    assert.equal(patrol.manifestSha256, hash(join(folder, 'manifest.json')))
    const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'))
    assert.equal(manifest.files.length, 10)
    const lines = JSON.parse(readFileSync(join(folder, 'intervals.geojson'), 'utf8'))
    assert.equal(lines.surveySha256, patrol.surveySha256)
    assert.equal(lines.features.length, 6)
    const route = JSON.parse(readFileSync(join(folder, 'blind/locations.geojson'), 'utf8'))
    assert.equal(route.features.length, 4)
    assert.equal(route.features[3].properties.sample, 'span-04')
    const worksheet = readFileSync(join(folder, 'blind/checks.csv'), 'utf8')
    const checked = join(folder + '-returned.csv')
    writeFileSync(checked, worksheet.replace('span-01,unchecked', 'span-01,present').replace('span-02,unchecked', 'span-02,absent'))
    const result = run(folder === fenceA, 'farming:compare', join(folder, 'survey.csv'), checked)
    assert.equal(result.flagged.present, 1)
    assert.equal(result.clear.absent, 1)
    assert.equal(result.unknown.unchecked, 2)
    for (const entry of manifest.files) assert.equal(entry.sha256, hash(join(folder, entry.path)))
  }
  const protocol = (name: string) => example('harvest/trial/' + name + '.csv')
  const paired = ['farming:harvest', protocol('plan'), protocol('samples'), '2026-09-02T11:00:00Z',
    '--review', protocol('review'), '--independent', protocol('independent')]
  for (const compiled of [false, true]) {
    assert.equal(runExpecting(2, compiled, ...paired).validation.trial.status, 'incomplete')
    const scored = run(compiled, ...paired, '--outcomes', protocol('outcomes'))
    assert.equal(scored.validation.trial.status, 'met')
    assert.equal(scored.validation.trial.labour.savedSeconds, 600)
    assert.equal(scored.harvestAuthorized, false)
  }
  const harvestArgs = ['farming:harvest', example('harvest/plan.csv'), example('harvest/samples.csv'), '2026-09-02T11:00:00Z', '--review', example('harvest/review.csv'), '--survey']
  const harvestA = join(root, 'source-harvest.csv'), harvestB = join(root, 'compiled-harvest.csv')
  const harvest = runExpecting(2, false, ...harvestArgs, harvestA)
  assert.deepEqual(runExpecting(2, true, ...harvestArgs, harvestB), harvest)
  assert.equal(harvest.harvestAuthorized, false)
  assert.deepEqual(harvest.zones.map((z: { decision: string }) => z.decision), ['ready', 'hold', 'unknown', 'unknown'])
  assert.equal(harvest.surveySha256, hash(harvestA))
  assert.equal(harvest.surveySha256, hash(harvestB))
  const repeatArgs = ['farming:harvest', example('harvest/repeat/plan.csv'), example('harvest/repeat/samples.csv'),
    '2026-09-03T11:00:00Z', '--review', example('harvest/repeat/review.csv'),
    '--previous', example('harvest'), '--since', '2026-09-02T11:00:00Z', '--field']
  const repeated = runExpecting(2, false, ...repeatArgs, join(root, 'harvest-repeat-source'))
  assert.deepEqual(runExpecting(2, true, ...repeatArgs, join(root, 'harvest-repeat-compiled')), repeated)
  assert.equal(repeated.repeat.previousSurveySha256, harvest.surveySha256)
  assert.equal(repeated.repeat.currentSurveySha256, repeated.surveySha256)
  assert.equal(repeated.repeat.harvestAuthorized, false)
  assert.deepEqual(repeated.repeat.zones.map((z: { change: string }) => z.change),
    ['recheck', 'hold-to-ready', 'verify-harvest', 'recheck'])
  assert.equal(repeated.repeat.requiresHarvestCheck, true)
  const trialArgs = [...harvestArgs.slice(0, -1), '--independent', example('harvest/independent.csv'), '--outcomes', example('harvest/outcomes.csv'), '--field']
  const fieldA = join(root, 'field-a'), fieldB = join(root, 'field-b')
  const trial = runExpecting(2, false, ...trialArgs, fieldA)
  assert.deepEqual(runExpecting(2, true, ...trialArgs, fieldB), trial)
  assert.equal(trial.validation.comparison.misses, 1)
  assert.equal(trial.validation.comparison.falseAlarms, 1)
  assert.equal(trial.validation.dispositionAgreement.fraction, 0.5)
  for (const folder of [fieldA, fieldB]) {
    assert.equal(trial.bundle.manifestSha256, hash(join(folder, 'manifest.json')))
    assert.equal(hash(join(folder, 'checks.csv')), hash(example('harvest/checks.csv')))
    const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'))
    assert.equal(manifest.files.length, 12)
    for (const entry of manifest.files) assert.equal(entry.sha256, hash(join(folder, entry.path)))
  }
  const blind = join(root, 'harvest-checks.csv')
  const blank = run(true, 'farming:worksheet', harvestA, blind)
  assert.equal(blank.surveySha256, harvest.surveySha256)
  const unchecked = runExpecting(2, false, 'farming:compare', harvestB, blind)
  assert.equal(unchecked.unchecked, 4)
  assert.equal(unchecked.unknownCoverage, 2)
  const checked = run(true, 'farming:compare', harvestA, example('harvest/checks.csv'))
  assert.deepEqual(run(false, 'farming:compare', harvestB, example('harvest/checks.csv')), checked)
  assert.equal(checked.task, 'harvest-ready')
  assert.equal(checked.falseAlarms, 1)
  assert.equal(checked.misses, 1)
  assert.equal(checked.unknown.present, 1)
  assert.equal(checked.unknown.unchecked, 1)
  const source = collection(false)
  const compiled = collection(true)
  assert.equal(source.dataset, compiled.dataset)
  assert.notEqual(source.attempt, compiled.attempt)
  const survey = example('farming-scouting.csv')
  const worksheet = join(root, 'checks.csv')
  const receipt = run(true, 'farming:worksheet', survey, worksheet)
  assert.equal(receipt.surveySha256, hash(survey))
  assert.equal(receipt.worksheetSha256, hash(worksheet))
  assert.equal(receipt.samples, 6)
  assert.deepEqual(run(false, 'farming:worksheet', survey, join(root, 'source.csv')), receipt)
  assert.equal(hash(join(root, 'source.csv')), receipt.worksheetSha256)
  const args = ['farming:compare', example('farming-scouting.csv'), example('farming-checks.csv')]
  const report = run(false, ...args)
  assert.deepEqual(run(true, ...args), report)
  assert.equal(report.source, 'synthetic')
  assert.equal(report.comparable, 4)
  assert.equal(report.misses, 1)
  assert.equal(report.falseAlarms, 1)
  for (const [draw, status] of [['6,2', 0], ['6,3', 2]] as const) {
    const issueDraw = (compiled: boolean) => {
      const path = join(root, 'draw-' + compiled + '-' + draw + '.csv')
      const result = run(compiled, 'farming:worksheet', survey, path, '--draw', draw)
      assert.equal(hash(path), receipt.worksheetSha256)
      return result
    }
    const issued = issueDraw(true)
    assert.deepEqual(issueDraw(false), issued)
    const plan = join(root, 'plan-' + draw + '.json')
    writeFileSync(plan, JSON.stringify(issued) + '\n', { flag: 'wx' })
    const withPlan = [...args, '--draw-plan', plan]
    const scored = runExpecting(status, true, ...withPlan)
    assert.deepEqual(runExpecting(status, false, ...withPlan), scored)
    assert.equal(scored.draw.totals.unchecked, status === 2 ? 1 : 0)
    assert.equal(scored.draw.totals.bothGroupsChecked, true)
    assert.equal(scored.draw.extra, 3)
  }
  const groupedArgs = ['farming:compare', survey, example('farming-pest-checks.csv')]
  const grouped = run(true, ...groupedArgs)
  assert.deepEqual(run(false, ...groupedArgs), grouped)
  assert.equal(grouped.byWeeds.present.misses, 1)
  assert.equal(grouped.byDamage.present.falseAlarms, 1)
  assert.equal(grouped.byWeeds.unchecked.unknownCoverage, 1)
  const countArgs = ['farming:compare', survey, example('farming-pest-counts.csv')]
  const counted = run(true, ...countArgs)
  assert.deepEqual(run(false, ...countArgs), counted)
  assert.equal(counted.counts.clear.pestsPerPlant, 1.2)
  assert.equal(counted.counts.flagged.pestsPerPlant, null)
  assert.equal(counted.counts.unknown.plants, 4)
  const tillerArgs = ['farming:compare', survey, example('farming-pest-tillers.csv')]
  const wheat = run(true, ...tillerArgs)
  assert.deepEqual(run(false, ...tillerArgs), wheat)
  assert.equal(wheat.version, 4)
  assert.deepEqual(wheat.counts.clear, { sites: 2, tillers: 10, pests: 3, pestsPerTiller: 0.3 })
  assert.equal(wheat.counts.flagged.pestsPerTiller, null)
  assert.equal(wheat.counts.unknown.tillers, 5)
  console.log(JSON.stringify({
    kind: 'synthetic-farm-install-check', platform: process.platform, arch: process.arch, bun: Bun.version, practiceDepths, surveyReplay,
    binarySha256: hash(binary), source, compiled, indexReplay, colourReplay, repeatHarvestManifestSha256: repeated.bundle.manifestSha256, physicalFlightEnabled: false,
  }))
}
finally {
  rmSync(root, { recursive: true, force: true })
}
