import { checkSurveyReplay } from './check-survey-replay'
import { checkOfflineExamples, offlineExamples } from './check-offline-examples'
import { checkPracticeDepths, writePracticeObserver } from './check-practice-depths'
import { farmCommandResult } from './farm-command-result'
import { samplingInputs } from './seed-scouting-review'
import { checkColourReplay } from './check-colour-replay'
import { checkIndexReplay, indexReplayArgs } from './check-index-replay'
import { qualifyFarmWorkspace } from './qualify-farm-workspace'
import { qualifySerialScout } from './qualify-serial-scout'
import { qualifyFullStill } from './qualify-full-still'
import { qualifyStillScout } from './qualify-still-scout'
import { boundedSurvey } from './scouting-alignment-fixture'
import { farmGuide, farmGuides } from './farm-guides'
import { farmInstaller } from './farm-installer'
import assert from 'node:assert/strict'
import { runSpawnSync as spawnSync } from './lib/bounded-spawn'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

// Assemble a private Linux bench transfer from an already qualified build.
// This does not install firmware, enroll a trust root or publish a release.
const [revision, receiptPath, output, browserPath, browserDigest] = process.argv.slice(2)
assert(revision && /^[0-9a-f]{40}$/.test(revision) && receiptPath && output
  && (process.argv.length === 5 || (process.argv.length === 7 && browserPath && browserDigest && /^[a-f0-9]{64}$/.test(browserDigest))),
  'Supply a full build commit, qualification receipt, new output directory and optionally a browser rehearsal directory and manifest digest')
assert(process.platform === 'linux' && process.arch === 'arm64' && Bun.version === '1.4.4' && process.getuid?.() !== 0)
const qualification = JSON.parse(readFileSync(receiptPath, 'utf8'))
const binary = resolve('storage/runtime-build/cli/drone')
const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')
assert(qualification.kind === 'synthetic-farm-install-check' && qualification.platform === 'linux' && qualification.arch === 'arm64'
  && qualification.bun === Bun.version && qualification.physicalFlightEnabled === false && qualification.binarySha256 === sha(binary))
assert(/^[0-9a-f]{64}$/.test(qualification.compiled.dataset) && qualification.source.dataset === qualification.compiled.dataset)
const files = [
  ...offlineExamples,
  'docs/arducopter-sitl-crosshatch.json', 'LICENSE.md', ...farmGuides, 'resources/functions/drone/camera/imx500_worker.py',
  ...['earlier', 'later'].flatMap(visit => ['input.json', 'red.f32', 'nir.f32'].map(file => 'examples/index-map/' + visit + '/' + file)),
  'examples/index-map/input.json', 'examples/index-map/red.f32', 'examples/index-map/nir.f32',
  'examples/field-camera.json', 'examples/field-stills.json', 'examples/field-plot.geojson',
  'examples/field-simulation.json', 'examples/field-simulation.geojson', 'examples/field-vga.json', 'examples/field-diagonal.json',
  'examples/field.geojson', 'examples/field-strip.geojson', 'examples/field-narrow.geojson', 'examples/field-survey.json',
  'examples/roots/plan.json', 'examples/roots/checks/200.json', 'examples/roots/checks/450.json',
  'examples/roots/colorado/plan.json', ...[75, 300, 600, 900].map(depth => 'examples/roots/colorado/checks/' + depth + '.json'),
  'examples/herd/view.json', 'examples/herd/view.png', 'examples/herd/marks.json', 'examples/survey-farm.json', 'examples/farming-plan.json', 'examples/farming-collection.json', 'examples/application-aerial-water.json',
  'examples/fence/ground-checks.csv', 'examples/visit/survey-packs.json', 'examples/limited-visit/survey-packs.json',
  'examples/survey-two-packs.json', 'examples/survey-74wh.json', 'examples/survey-packs.json', 'examples/survey-series.json', 'examples/survey-offset.json', 'examples/fence/photos/campaign.json',
  ...['prior-1', 'prior-2', 'prior-3', 'prior-4', 'today-1', 'today-2', 'today-3'].map(name => 'examples/fence/photos/' + name + '.png'),
  'examples/farming-costs.csv', 'examples/farming-crew.csv', 'examples/farming-shared-costs.csv', 'examples/farming-fence-costs.csv', 'examples/farming-checks.csv', 'examples/farming-pest-checks.csv', 'examples/farming-pest-counts.csv', 'examples/farming-pest-tillers.csv', 'examples/farming-scouting.csv',
  'examples/canopy/before.json', 'examples/canopy/after.json', 'examples/canopy/maintenance.json',
  'examples/canopy/soil-plan.json', 'examples/canopy/soil-checks.json',
  'examples/canopy/visit-1.json', 'examples/canopy/visit-2.json',
  'examples/harvest/plan.csv', 'examples/harvest/samples.csv', 'examples/harvest/review.csv', 'examples/harvest/checks.csv',
  ...['plan', 'samples', 'review'].map(name => 'examples/harvest/repeat/' + name + '.csv'),
  ...['plan', 'samples', 'review', 'independent', 'outcomes'].map(name => 'examples/harvest/trial/' + name + '.csv'),
  'examples/harvest/independent.csv', 'examples/harvest/outcomes.csv',
  ...['fence/route', 'fence/prior', 'fence/today', 'fence/review', 'pests/route', 'pests/history', 'pests/review',
    'herd/block', 'herd/reference', 'herd/complete', 'herd/occluded', 'herd/history', 'registration/campaign', 'registration/joins'].map(name => 'examples/' + name + '.json'),
  ...['cameras.txt', 'images.txt', 'survey.json'].map(file => 'examples/photo-checks/' + file),
  ...['terrain', 'field-map'].flatMap(name => ['metadata.json', 'checkpoints.json', 'field.asc'].map(file => 'examples/' + name + '/' + file)),
  ...[0, 1, 2].flatMap(i => [0, 4].map(x => 'examples/registration/frame-' + i + '-' + x + '.png')),
]
const scratch = mkdtempSync(join(tmpdir(), 'farm-companion-'))
const label = 'drone-farm-linux-arm64-' + revision.slice(0, 12)
function run(command: string, args: string[], cwd: string) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 180000, maxBuffer: 1024 * 1024 })
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
}
try {
  const folder = join(scratch, label)
  mkdirSync(folder, { mode: 0o700 })
  const shipped = new Set([...files, 'drone', 'build.json'])
  for (const path of [...files, 'drone']) {
    const source = path === 'drone' ? binary : path
    assert(lstatSync(source).isFile())
    const target = join(folder, path)
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    if (farmGuides.includes(path)) writeFileSync(target, farmGuide(path, shipped, revision), { flag: 'wx', mode: 0o600 })
    else copyFileSync(source, target)
    chmodSync(target, path === 'drone' ? 0o700 : 0o600)
  }
  // Include the two bound declarations alongside the six existing synthetic photographs.
  const [boundedRoute, boundedCampaign] = boundedSurvey(join(scratch, 'bounded'))
  for (const [source, name] of [[boundedRoute, 'local-route'], [boundedCampaign, 'local-campaign']] as const) {
    const target = 'examples/registration/' + name + '.json'
    copyFileSync(source, join(folder, target))
    chmodSync(join(folder, target), 0o600)
    files.push(target)
  }
  const mixed = 'examples/mixed-colour'
  mkdirSync(join(folder, mixed), { mode: 0o700 })
  await samplingInputs(join(folder, mixed), 3, 'mixed')
  for (const name of readdirSync(join(folder, mixed))) {
    const path = mixed + '/' + name
    chmodSync(join(folder, path), 0o600)
    files.push(path)
  }
  const build = { kind: 'farm-companion-bench-v1', revision, bun: Bun.version, arch: process.arch, platform: process.platform,
    executableSha256: qualification.binarySha256, lockSha256: sha('bun.lock'), hardwareVerified: false, physicalFlightEnabled: false }
  writeFileSync(join(folder, 'build.json'), JSON.stringify(build, null, 2) + '\n', { mode: 0o600 })
  const sums = [...files, 'drone', 'build.json'].sort().map(name => sha(join(folder, name)) + '  ' + name + '\n').join('')
  writeFileSync(join(folder, 'SHA256SUMS'), sums, { mode: 0o600 })
  const filename = label + '.tar.gz', archive = join(scratch, filename)
  run('tar', ['--sort=name', '--format=ustar', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner', '-czf', archive, label], scratch)
  const archiveSha256 = sha(archive)
  const installerName = label + '.sh', installer = join(scratch, installerName)
  writeFileSync(installer, farmInstaller(label, archiveSha256), { flag: 'wx', mode: 0o600 })
  const home = join(scratch, 'operator home')
  mkdirSync(home, { mode: 0o700 })
  function launchInstaller(path: string) {
    const installation = spawnSync('/bin/sh', [path], {
      cwd: home, env: { HOME: home }, encoding: 'utf8', timeout: 180000, maxBuffer: 1024 * 1024,
    })
    if (installation.error) throw installation.error
    return installation
  }
  const install = launchInstaller(installer)
  assert.equal(install.status, 0, install.stderr)
  const roots = readdirSync(home).filter(name => /^drone-bench\.[A-Za-z0-9]{8}$/.test(name))
  assert.equal(roots.length, 1)
  const root = join(home, roots[0]!)
  const installed = join(root, label)
  assert.equal(lstatSync(root).mode & 0o777, 0o700)
  assert(install.stderr.includes('Installed in ' + installed))
  run('sha256sum', ['--strict', '-c', 'SHA256SUMS'], installed)
  const surveyReplay = checkSurveyReplay(join(root, 'survey-installed'), join(installed, 'examples'), (...args) => JSON.parse(run('./drone', args, installed)))
  assert.deepEqual(surveyReplay, qualification.surveyReplay)
  for (const guide of farmGuides) {
    const text = readFileSync(join(installed, guide), 'utf8')
    for (const [, path] of text.matchAll(/\]\(([^)\s#]+)(?:#[^)\s]*)?\)/g)) {
      if (!path || /^[a-z]+:/i.test(path)) continue
      const target = join(dirname(guide), path)
      assert(shipped.has(target) && lstatSync(join(installed, target)).isFile(), guide + ' missing ' + path)
    }
  }
  checkOfflineExamples(installed)
  const workspace = await qualifyFarmWorkspace(join(installed, 'drone'))
  const inspection = join(root, 'measured-rail')
  const rail = spawnSync('./drone', ['farming:fence', 'examples/fence/route.json', 'examples/fence/prior.json',
    'examples/fence/today.json', '1796631300000', inspection], { cwd: installed, encoding: 'utf8', timeout: 90000 })
  assert.equal(rail.status, 2, rail.stderr)
  const receipt = JSON.parse(rail.stdout)
  assert.equal(receipt.manifestSha256, sha(join(inspection, 'manifest.json')))
  const comparedRail = spawnSync('./drone', ['farming:compare', join(inspection, 'survey.csv'), 'examples/fence/ground-checks.csv',
    '--fence-manifest-sha256', receipt.manifestSha256], { cwd: installed, encoding: 'utf8', timeout: 90000 })
  assert.equal(comparedRail.status, 2, comparedRail.stderr)
  assert.deepEqual(JSON.parse(comparedRail.stdout).measured, { gaps: 4, measuredMm: 8225, lossMm: 50, stableMm: 175, unknownMm: 8000 })
  const maps = join(root, 'landmark-maps'), scout = join(root, 'landmark-review')
  const mapped = JSON.parse(run('./drone', ['mapping:register', 'examples/registration/local-route.json',
    'examples/registration/local-campaign.json', maps], installed))
  assert.equal(mapped.unknownPixels, 0)
  const screened = spawnSync('./drone', ['farming:scout', maps, mapped.manifestSha256, '1796518500000', scout],
    { cwd: installed, encoding: 'utf8', timeout: 90000 })
  assert.equal(screened.status, 2, screened.stderr)
  assert.equal(screened.stderr, '')
  const local = JSON.parse(screened.stdout)
  assert.equal(local.alignment.outsideReach, 9)
  assert.equal(local.unknownCells, 9)
  assert.equal(local.surveySha256, sha(join(scout, 'survey.csv')))
  assert(readFileSync(join(scout, 'survey.csv'), 'utf8').includes('cell-95,unknown\n'))
  const colourFolder = join(root, 'colour')
  mkdirSync(colourFolder)
  const colourReplay = checkColourReplay(mixed, colourFolder, (...args) => {
    const start = performance.now()
    const result = spawnSync('./drone', args, { cwd: installed, encoding: 'utf8', timeout: 90000 })
    return farmCommandResult('drone', args[0]!, 2, result, performance.now() - start)
  })
  assert.deepEqual(colourReplay, qualification.colourReplay)
  const landmarkReview = { map: mapped.manifestSha256, survey: local.surveySha256, outsideReach: local.alignment.outsideReach }
  // Only vendor calls are simulated. Never put test modules or captures in the transfer.
  const worker = 'resources/functions/drone/camera/imx500_worker.py'
  assert.equal(sha(join(installed, worker)), sha(worker))
  for (const [count, stream] of [[0, 'normal'], [2, 'normal'], [1, 'cropped'], [1, 'normal']] as const) {
    const name = 'camera-test-' + count + '-' + stream
    const target = join(root, name)
    const attempt = spawnSync(join(installed, 'drone'), ['payloads:capture', '--driver', 'imx500', '--project', installed, '--output', target], {
      cwd: home, encoding: 'utf8', timeout: 30000,
      env: { HOME: home, DRONE_CAMERA_PYTHON: resolve('tests/fixtures/camera/still.py'), FIXTURE_CAMERA_COUNT: String(count), FIXTURE_STREAM: stream },
    })
    if (attempt.error) throw attempt.error
    if (count !== 1 || stream === 'cropped') {
      assert.equal(attempt.status, 1)
      assert.match(attempt.stderr, count !== 1 ? /Select exactly one connected IMX500/ : /Expected IMX500 main stream 640x480 RGB888/)
      assert(!readdirSync(root).includes(name))
      continue
    }
    assert.equal(attempt.status, 0, attempt.stderr)
    const receipt = JSON.parse(attempt.stdout)
    const manifest = JSON.parse(readFileSync(join(target, 'capture.json'), 'utf8'))
    assert.equal(receipt.sha256, sha('tests/fixtures/camera/green.jpg'))
    assert.equal(manifest.sha256, sha(join(target, 'capture.jpg')))
    assert.equal(manifest.sha256, receipt.sha256)
    assert.equal(manifest.camera.deviceId, 'fixture-0')
    assert.equal(manifest.exposureTimeUs, 750)
    assert.equal(manifest.association.status, 'unavailable')
    assert.equal(manifest.association.georeferenced, false)
    assert.equal(manifest.physicalFlightEnabled, false)
    assert.equal(lstatSync(target).mode & 0o777, 0o700)
    for (const file of ['capture.jpg', 'capture.json']) assert.equal(lstatSync(join(target, file)).mode & 0o777, 0o600)
  }
  // A late reply from the real worker must fail before the first shutter request.
  const late = spawnSync(join(installed, 'drone'), ['payloads:capture', '--driver', 'imx500', '--project', installed, '--output', join(root, 'late-camera')], {
    cwd: home, encoding: 'utf8', timeout: 30000,
    env: { HOME: home, DRONE_CAMERA_PYTHON: resolve('tests/fixtures/camera/still.py'), FIXTURE_CAMERA_COUNT: '1', FIXTURE_SYNC_DELAY: 'late' },
  })
  if (late.error) throw late.error
  assert.equal(late.status, 1, late.stderr)
  const split = late.stderr.match(/Camera sync failed before capture 1 \(round trip ([\d.]+) ms exceeds 10 ms, before worker timestamp \[([\d.]+), ([\d.]+)\] ms, after worker timestamp \[([\d.]+), ([\d.]+)\] ms, reading 4 of 4\)/)
  assert(split, late.stderr)
  const [elapsed, earliest, latest, minimum, maximum] = split.slice(1).map(Number)
  assert(elapsed! >= 25 && earliest! >= 0 && latest! >= earliest! && maximum! >= 25 && maximum! >= minimum! && minimum! >= 0, late.stderr)
  assert(earliest! + minimum! <= elapsed! && latest! + maximum! >= elapsed!, late.stderr)
  assert(!readdirSync(root).includes('late-camera'))
  await qualifyFullStill(join(installed, 'drone'), installed)
  await qualifyStillScout(installed, join(root, 'synthetic-scout'))
  const concurrent = await qualifySerialScout(installed, join(root, 'synthetic-scout'))
  const indexMap = JSON.parse(run('./drone', ['agriculture:index', 'examples/index-map/input.json', join(root, 'index-map'), '--blocks', '2'], installed))
  assert.equal(indexMap.observed, 8)
  assert.equal(indexMap.mean, 0.28125)
  const blocks = JSON.parse(readFileSync(join(root, 'index-map/blocks.geojson'), 'utf8'))
  assert.deepEqual(blocks.features.map((f: { properties: { mean: number } }) => f.properties.mean), [0.125, 0.4375])
  const change = join(root, 'index-change')
  const comparison = spawnSync('./drone', indexReplayArgs('examples', change), { cwd: installed, encoding: 'utf8', timeout: 30000 })
  assert.equal(comparison.status, 2, comparison.stderr)
  assert.equal(comparison.stderr, '')
  const indexReplay = checkIndexReplay(change, JSON.parse(comparison.stdout))
  assert.deepEqual(indexReplay, qualification.indexReplay)
  const field = JSON.parse(run('./drone', ['mapping:plan', '--sorties', '--config', 'examples/field-survey.json', '--field', 'examples/field.geojson'], installed))
  assert.equal(field.physicalFlightEnabled, false)
  assert.equal(field.field.sha256, sha(join(installed, 'examples/field.geojson')))
  assert.equal(field.field.lanes.features.length, 8)
  assert.equal(field.config.holes.length, 1)
  assert.equal(field.estimatedPhotos, 74)
  const offsetReport = run('./drone', ['mapping:plan', '--config', 'examples/survey-offset.json'], installed)
  const offset = JSON.parse(offsetReport)
  assert.deepEqual(offset.config.calibration.extrinsics.translationM, [.1055, 0, .06])
  assert.equal(offset.lanes.length, 6)
  assert.equal(offset.estimatedPhotos, 42)
  assert.equal(offset.triggerIntervalMs, 676)
  const offsetPlanSha256 = createHash('sha256').update(offsetReport).digest('hex')
  const storedField = JSON.parse(run('./drone', ['mapping:plan', '--sorties', '--compare-headings',
    '--config', 'examples/field-camera.json', '--field', 'examples/field-plot.geojson',
    '--series', 'examples/survey-series.json', '--packs', 'examples/survey-packs.json'], installed))
  assert.equal(storedField.series.totalBudgetBytes, 738 * 1048576)
  assert.equal(storedField.headings.best.series.totalBudgetBytes, 714 * 1048576)
  assert.equal(storedField.headings.best.totalCents, 20759)
  const visit = JSON.parse(run('./drone', ['mapping:plan', '--sorties', '--compare-headings',
    '--config', 'examples/field-camera.json', '--field', 'examples/field-plot.geojson',
    '--series', 'examples/survey-series.json', '--packs', 'examples/visit/survey-packs.json'], installed))
  assert.equal(visit.headings.best.visit.totalSeconds, 5371)
  assert.equal(visit.headings.best.totalCents, 67759)
  const limitedStart = performance.now()
  const limitedResult = spawnSync('./drone', ['mapping:plan', '--sorties', '--compare-headings',
    '--config', 'examples/field-camera.json', '--field', 'examples/field-plot.geojson',
    '--series', 'examples/survey-series.json', '--packs', 'examples/limited-visit/survey-packs.json'],
  { cwd: installed, encoding: 'utf8', timeout: 90000 })
  const limitedVisit = farmCommandResult('drone', 'mapping:plan', 2, limitedResult, performance.now() - limitedStart)
  assert.equal(limitedVisit.packBudget.minimumPacksInWindow, 2)
  assert.equal(limitedVisit.packBudget.selected, null)
  assert.equal(limitedVisit.headings.options.length, 24)
  assert.equal(limitedVisit.headings.best, null)
  assert.equal(limitedVisit.headings.simulatorCandidate, null)
  const strip = JSON.parse(run('./drone', ['mapping:plan', '--sorties', '--compare-headings', '--config', 'examples/field-survey.json', '--field', 'examples/field-strip.geojson'], installed))
  assert.equal(strip.headings.options[0].missed, 70)
  assert.equal(strip.headings.best.headingDeg, 90)
  assert.equal(strip.headings.best.missed, 0)
  assert.equal(strip.config.headingDeg, 0)
  const narrow = JSON.parse(run('./drone', ['mapping:plan', '--sorties', '--compare-headings', '--config', 'examples/field-survey.json', '--field', 'examples/field-narrow.geojson'], installed))
  const original = narrow.headings.options[0]
  assert.deepEqual([original.missed, original.singleView, original.edgeMissed, original.eligible], [0, 0, 85, false])
  assert.equal(narrow.headings.best.headingDeg, 90)
  assert.equal(narrow.field.gaps.features[0].geometry.coordinates.length, 85)
  const campaign = JSON.parse(run('./drone', ['mapping:plan', '--sorties', '--config', 'examples/survey-farm.json'], installed))
  assert.equal(campaign.evidence, 'planned-only')
  assert.equal(campaign.physicalFlightEnabled, false)
  assert.equal(campaign.flights.length, 2)
  assert.equal(campaign.estimatedPhotos, 336)
  assert.equal(campaign.coverage.coveredSamples, 4096)
  for (const flight of campaign.flights) assert(flight.ownedSimulator.blockers.includes('radius'))
  const budget = JSON.parse(run('./drone', ['mapping:plan', '--sorties', '--config', 'examples/survey-74wh.json',
    '--packs', 'examples/survey-packs.json'], installed))
  assert.equal(budget.physicalFlightEnabled, false)
  assert.equal(budget.flights.length, 8)
  assert.equal(budget.photoLimitPerFlight, 54)
  assert.equal(budget.packBudget.minimumPacksInWindow, 6)
  assert.equal(budget.packBudget.selected.packs, 8)
  assert.equal(budget.packBudget.selected.totalCents, 74125)
  const streamed = JSON.parse(run('./drone', ['mapping:plan', '--sorties', '--config', 'examples/survey-74wh.json',
    '--packs', 'examples/survey-packs.json', '--series', 'examples/survey-series.json'], installed))
  assert.deepEqual(streamed.flights.map((flight: { estimatedPhotos: number }) => flight.estimatedPhotos), [114, 145, 77])
  assert.equal(streamed.packBudget.selected.totalCents, 34300)
  assert.equal(streamed.series.cadenceVerified, false)
  const timed = JSON.parse(run('./drone', ['mapping:plan', '--sorties', '--config', 'examples/survey-74wh.json',
    '--packs', 'examples/survey-packs.json', '--series', 'examples/survey-series.json',
    '--sitl-timing', 'docs/arducopter-sitl-crosshatch.json'], installed))
  assert.deepEqual(timed.flights.map((flight: { estimatedPhotos: number }) => flight.estimatedPhotos), [114, 134, 88])
  assert.equal(timed.replay.sourceSha256, sha(join(installed, 'docs/arducopter-sitl-crosshatch.json')))
  assert.equal(timed.packBudget.selected.totalCents, 34809)
  assert.equal(timed.physicalFlightEnabled, false)
  const audit = JSON.parse(run('./drone', ['farming:herd', 'examples/herd/block.json', 'examples/herd/complete.json',
    '1796631300000', join(root, 'reference-check'), '--reference', 'examples/herd/reference.json'], installed))
  assert.equal(audit.comparison.scores.missed, 1)
  assert.equal(audit.comparison.scores.falsePositives, 1)
  const phone = JSON.parse(run('./drone', ['farming:herd', 'examples/herd/block.json', 'examples/herd/complete.json',
    '1796631300000', join(root, 'phone-check'), '--view', 'examples/herd/view.json', '--reference', 'examples/herd/marks.json'], installed))
  assert.deepEqual(phone.comparison.scores, audit.comparison.scores)
  const kit = JSON.parse(run('./drone', ['farming:practice', 'examples', join(root, 'practice')], installed))
  assert.equal(kit.files, 14)
  assert.equal(kit.manifestSha256, sha(join(root, 'practice/manifest.json')))
  const sampler = JSON.parse(run('./drone', ['farming:practice', 'examples', join(root, 'sampler'), '--moisture'], installed))
  assert.equal(sampler.profile, 'grower-moisture-v1')
  assert.equal(sampler.files, 2)
  assert.equal(sampler.manifestSha256, sha(join(root, 'sampler/manifest.json')))
  const completedKit = JSON.parse(run('./drone', ['farming:practice', 'examples', join(root, 'review-kit'), '--review'], installed))
  assert.equal(completedKit.profile, 'grower-review-v2')
  assert.equal(completedKit.files, 20)
  assert.equal(completedKit.manifestSha256, sha(join(root, 'review-kit/manifest.json')))
  const observer = join(root, 'practice-observer.json')
  writePracticeObserver(observer, revision)
  const practiceDepths = checkPracticeDepths(join(root, 'depth-check'), join(root, 'practice'), join(root, 'review-kit'),
    join(installed, 'examples/herd/marks.json'), observer, (exit, ...args) => {
      const start = performance.now()
      const result = spawnSync('./drone', args, { cwd: installed, encoding: 'utf8', timeout: 30000 })
      return farmCommandResult('drone', 'farming:trial', exit, result, performance.now() - start)
    })
  assert.deepEqual(practiceDepths, qualification.practiceDepths)
  if (browserPath) {
    const source = resolve(browserPath)
    const path = join(source, 'manifest.json')
    assert.equal(sha(path), browserDigest)
    const manifest = JSON.parse(readFileSync(path, 'utf8'))
    assert.equal(manifest.profile, 'browser-rehearsal-v4')
    assert.equal(manifest.revision, revision)
    assert.equal(manifest.synthetic, true)
    assert.equal(manifest.participantVerified, false)
    const profiles = ['grower-walkthrough-v1', 'grower-ground-v1', 'grower-review-v2', 'grower-water-v1', 'grower-irrigation-v1']
    const answers = ['pests.csv', 'fence.csv', 'herd-marks.json', 'soil/200.json', 'soil/450.json']
    const required = new Set([...profiles.flatMap(name => [name + '.json', 'expected/' + name + '.json']),
      ...answers.map(name => 'returns/' + name), 'expected/paired.json', 'expected/swapped.json',
      'plant-counts.csv', 'expected/plant-counts.json'])
    const replay = join(root, 'browser-replay')
    for (const file of manifest.files) {
      assert(required.delete(file.path))
      const target = join(replay, file.path)
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
      copyFileSync(join(source, file.path), target)
      assert.equal(sha(target), file.sha256)
    }
    assert.equal(required.size, 0)
    const expected = (name: string) => readFileSync(join(replay, 'expected', name + '.json'), 'utf8')
    for (const name of profiles) {
      const result = run('./drone', ['farming:trial', join(replay, name + '.json')], installed)
      assert.equal(result, expected(name))
      const trial = JSON.parse(result)
      assert.equal(trial.profile, name)
      assert.equal(trial.mode, 'rehearsal')
      assert.equal(trial.revision, revision)
      assert.equal(trial.participantVerified, false)
      assert.equal(trial.fieldAcceptanceVerified, false)
    }
    const counts = run('./drone', ['farming:compare', join(root, 'review-kit/pests/survey.csv'), join(replay, 'plant-counts.csv')], installed)
    assert.equal(counts, expected('plant-counts'))
    assert.deepEqual(JSON.parse(counts).counts.clear, { sites: 1, plants: 5, pests: 12, pestsPerPlant: 2.4 })
    assert.deepEqual(JSON.parse(counts).counts.flagged, { sites: 1, plants: 8, pests: 0, pestsPerPlant: 0 })
    const returns = join(replay, 'returns')
    const args = ['farming:trial', join(replay, 'grower-ground-v1.json'), '--kit', join(root, 'practice'), '--returns', returns]
    const paired = run('./drone', args, installed)
    assert.equal(paired, expected('paired'))
    assert.equal(JSON.parse(paired).returns.allFilesMatch, true)
    const shallowReturn = join(returns, 'soil/200.json'), deepReturn = join(returns, 'soil/450.json')
    const deepBytes = readFileSync(deepReturn)
    copyFileSync(shallowReturn, deepReturn)
    writeFileSync(shallowReturn, deepBytes)
    const swapped = spawnSync('./drone', args, { cwd: installed, encoding: 'utf8', timeout: 30000 })
    assert.equal(swapped.status, 2, swapped.stderr)
    assert.equal(swapped.stdout, expected('swapped'))
    const swappedRows = JSON.parse(swapped.stdout).returns.results
    assert.deepEqual(swappedRows.slice(0, 3), JSON.parse(paired).returns.results.slice(0, 3))
    for (const [index, depth] of [450, 200].entries()) {
      assert.equal(swappedRows[index + 3].status, 'invalid')
      assert.equal(swappedRows[index + 3].validatedDepthMm, depth)
    }
  }
  const review = join(root, 'root-zone')
  const soil = spawnSync('./drone', ['farming:roots', 'examples/roots/plan.json', review, '--checks', 'examples/roots/checks',
    '--as-of', '1796641500000'], { cwd: installed, encoding: 'utf8', timeout: 30000 })
  if (soil.error) throw soil.error
  assert.equal(soil.status, 2, soil.stderr)
  const report = JSON.parse(readFileSync(join(review, 'review.json'), 'utf8'))
  assert.equal(report.prescriptionCreated, false)
  assert.deepEqual(report.sites.map((site: { decision: string }) => site.decision),
    ['review-irrigation', 'below-trigger', 'recheck', 'unavailable'])
  assert.deepEqual(report.sites[3].returnVisit, {
    collectDepthsMm: [450], additionalDepthsMm: [], latestUpperBoundMs: 1796641989800,
  })
  const repeatDirectory = join(root, 'harvest-repeat')
  const repeat = spawnSync('./drone', ['farming:harvest', 'examples/harvest/repeat/plan.csv', 'examples/harvest/repeat/samples.csv',
    '2026-09-03T11:00:00Z', '--review', 'examples/harvest/repeat/review.csv', '--previous', 'examples/harvest',
    '--since', '2026-09-02T11:00:00Z', '--field', repeatDirectory], { cwd: installed, encoding: 'utf8', timeout: 30000 })
  if (repeat.error) throw repeat.error
  assert.equal(repeat.status, 2, repeat.stderr)
  const repeatReport = JSON.parse(repeat.stdout)
  const repeatHarvestManifestSha256 = sha(join(repeatDirectory, 'manifest.json'))
  assert.equal(repeatHarvestManifestSha256, qualification.repeatHarvestManifestSha256)
  assert.equal(repeatHarvestManifestSha256, repeatReport.bundle.manifestSha256)
  assert.equal(repeatReport.repeat.harvestAuthorized, false)
  assert.deepEqual(repeatReport.repeat.reviewAreaHa, { ready: 0.25, hold: 0, unknown: 0.5, verifyHarvest: 0.25 })
  const plots = JSON.parse(readFileSync(join(repeatDirectory, 'zones.geojson'), 'utf8'))
  assert.equal(plots.features.find((plot: { id: string }) => plot.id === 'plot-03').properties.reviewStatus, 'verify-harvest')
  for (const entry of JSON.parse(readFileSync(join(repeatDirectory, 'manifest.json'), 'utf8')).files)
    assert.equal(sha(join(repeatDirectory, entry.path)), entry.sha256)
  const result = install.stdout
  assert.equal(result, readFileSync(join(root, 'trial/receipt.json'), 'utf8'))
  const damaged = join(scratch, 'damaged transfer')
  mkdirSync(damaged)
  copyFileSync(installer, join(damaged, installerName))
  writeFileSync(join(damaged, filename), 'truncated')
  const rejected = launchInstaller(join(damaged, installerName))
  assert.equal(rejected.status, 1)
  assert.match(rejected.stderr, /Archive checksum mismatch/)
  assert.equal(rejected.stdout, '')
  const failed = readdirSync(home).filter(name => name.startsWith('drone-bench.') && name !== roots[0])
  assert.equal(failed.length, 1)
  assert.deepEqual(readdirSync(join(home, failed[0]!)), ['package.tar.gz'])
  assert.equal(result, readFileSync(join(root, 'trial/receipt.json'), 'utf8'))
  const bench = JSON.parse(result)
  assert(bench.kind === 'offline-farm-bench-v1' && bench.platform === 'linux' && bench.arch === 'arm64'
    && bench.standalone === true && bench.synthetic === true && bench.hardwareVerified === false && bench.physicalFlightEnabled === false
    && bench.executableSha256 === build.executableSha256 && bench.datasetSha256 === qualification.compiled.dataset)
  mkdirSync(output, { mode: 0o700 })
  copyFileSync(archive, join(output, filename))
  assert.equal(sha(join(output, filename)), archiveSha256)
  writeFileSync(join(output, filename + '.sha256'), archiveSha256 + '  ' + filename + '\n', { flag: 'wx', mode: 0o600 })
  copyFileSync(installer, join(output, installerName))
  const installerSha256 = sha(installer)
  assert.equal(sha(join(output, installerName)), installerSha256)
  console.log(JSON.stringify({ filename, archiveSha256, installerName, installerSha256, build, bench, surveyReplay, practiceDepths, concurrent, indexReplay, offsetPlanSha256, repeatHarvestManifestSha256, browserDigest, landmarkReview, colourReplay, workspace }))
}
finally { rmSync(scratch, { recursive: true, force: true }) }
