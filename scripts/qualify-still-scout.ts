import assert from 'node:assert/strict'
import { runSpawnSync as spawnSync } from './lib/bounded-spawn'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createImageData, encode } from 'ts-images'
import { pestHash } from '../resources/functions/drone/agriculture/pests'
import { exampleVisionCalibration, exampleVisionValidation } from '../resources/functions/drone/vision/fixtures'

/** Entirely synthetic. Simulate the camera API in a private test directory outside the transfer. */
export async function qualifyStillScout(installed: string, root: string) {
  mkdirSync(root, { mode: 0o700 })
  const route = join(installed, 'examples/pests/route.json')
  const lens = join(root, 'lens.json'), frame = join(root, 'scene.jpg')
  const calibration = { ...exampleVisionCalibration(), cameraId: 'fixture-0', modeId: 'imx500-rgb888-640x480-15', evidence: 'declared-bench' }
  writeFileSync(lens, JSON.stringify({ calibration, heldOut: exampleVisionValidation() }))
  function run(...args: string[]) {
    const result = spawnSync(join(installed, 'drone'), args, {
      cwd: root, timeout: 30000, encoding: 'utf8',
      env: { HOME: root, DRONE_CAMERA_PYTHON: resolve('tests/fixtures/camera/still.py'), FIXTURE_CAMERA_COUNT: '1', FIXTURE_JPEG: frame,
        FIXTURE_SYNC_DELAY: args.includes('--series') ? '1' : '' },
    })
    if (result.error) throw result.error
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  function point(x: number, y: number) {
    return { id: 'p-' + x + '-' + y, eastMm: 500000000 + x * 1000, northMm: 4100000000 - y * 1000,
      x: 80 + 40 * x, y: 80 + 40 * y, boundMm: 2 }
  }
  const registration = { control: [point(0, 0), point(12, 0), point(12, 8), point(0, 8)], checks: [point(2, 2), point(10, 2), point(6, 6)] }
  const visits = [], linkedVisits = []
  for (const sequence of [0, 1, 2]) {
    const scene = createImageData(640, 480, { bitDepth: 8, hasAlpha: true })
    // Grid columns 4..7 and rows 3..4. The first loss affects only columns 4..5.
    for (let y = 0; y < 480; y++) {
      for (let x = 0; x < 640; x++) {
        const bare = y >= 200 && y < 280 && x >= 240 && x < 240 + sequence * 80
        scene.data.set(bare ? [170, 95, 60, 255] : [47, 160, 55, 255], 4 * (640 * y + x))
      }
    }
    writeFileSync(frame, await encode(scene, 'jpeg'))
    const captureId = 'frame-' + sequence, triggerId = 'event-' + sequence, capturedAtMs = 1796000000000 + sequence * 86400000
    const files = run('payloads:capture', '--driver', 'imx500', '--project', installed, '--output', captureId, '--rectify', lens)
    const c = files.corrected
    assert.equal(c.jpegSha256, pestHash(readFileSync(frame)))
    assert.equal(c.captureSha256, pestHash(readFileSync(files.manifest)))
    assert.equal(c.calibrationSha256, pestHash(readFileSync(lens)))
    assert(c.masked > 0 && c.masked < 640 * 480 / 10)
    assert.equal(c.georeferenced, false)
    assert.equal(c.report.physicalCalibrationVerified, false)
    assert.equal(c.imageSha256, pestHash(readFileSync(c.image)))
    const folder = 'session-' + sequence
    const acquisition = run('payloads:capture', '--driver', 'imx500', '--project', installed, '--output', folder,
      '--rectify', lens, '--series', join(installed, 'examples/survey-series.json'), '--frames', '2')
    const sheet = run('mapping:series', route, folder, acquisition.manifestSha256)
    const segment = sheet.visits[0].series[0]
    assert.equal(segment.frames.length, 2)
    const log = JSON.parse(readFileSync(acquisition.manifest, 'utf8'))
    for (const [i, answer] of segment.frames.entries()) {
      assert.equal(answer.exposureUtcMs, null)
      assert.equal(answer.registration, null)
      assert.equal(answer.frameSha256, log.frames[i].manifestSha256)
      // Simulated UTC for this fixture only. Real forms need independent timing.
      answer.exposureUtcMs = capturedAtMs + Math.round(log.frames[i].capturedAtMs - log.frames[0].capturedAtMs)
      answer.registration = registration
    }
    linkedVisits.push({ sequence, visitId: 'visit-' + sequence, series: [segment] })
    copyFileSync(c.image, join(root, captureId + '.png'))
    visits.push({ sequence, visitId: 'visit-' + sequence, triggers: [{ captureId, triggerId, capturedAtMs, imageSha256: c.imageSha256 }],
      images: [{ captureId, triggerId, capturedAtMs, registration }] })
  }
  const linked = { profile: 'imx500-registration-v1', routeSha256: pestHash(readFileSync(route)),
    geometry: 'declared-flat-undistorted', independence: 'declared-held-out', toleranceMm: 20, maxVisitSpanMs: 60000, visits: linkedVisits }
  writeFileSync(join(root, 'linked.json'), JSON.stringify(linked))
  const registered = run('mapping:register', route, 'linked.json', 'series-maps')
  assert.equal(registered.images, 6)
  assert.equal(registered.unknownPixels, 0)
  const traced = run('mapping:trace', 'series-maps', registered.manifestSha256, 'visit-2', '13', '10', 'source')
  assert.equal(traced.point.photo.origin.indexSha256, linkedVisits[2]!.series[0].indexSha256)
  assert.equal(traced.point.photo.origin.requestId, linkedVisits[2]!.series[0].frames[0].requestId)
  const linkedReview = run('farming:scout', 'series-maps', registered.manifestSha256, '1796172860000', 'linked-scout')
  assert.equal(linkedReview.currentAlerts, 1)
  assert.equal(linkedReview.treatmentAuthorized, false)
  const series = run('payloads:capture', '--driver', 'imx500', '--project', installed, '--output', 'series',
    '--rectify', lens, '--series', join(installed, 'examples/survey-series.json'), '--frames', '3')
  assert.equal(series.count, 3)
  assert.equal(series.piHealth, undefined)
  if (process.platform === 'linux' && !existsSync('/proc/device-tree/model')) {
    const output = join(root, 'unsupported-board')
    const rejected = spawnSync(join(installed, 'drone'), ['payloads:capture', '--driver', 'imx500', '--project', installed,
      '--output', output, '--rectify', lens, '--series', join(installed, 'examples/survey-series.json'), '--frames', '3', '--pi-health'],
    { cwd: root, timeout: 30000, encoding: 'utf8', env: { HOME: root, DRONE_CAMERA_PYTHON: join(root, 'no-worker') } })
    assert.equal(rejected.status, 1)
    assert.match(rejected.stderr, /device-tree\/model|Pi 5 health evidence unavailable/)
    assert.equal(rejected.stdout, '')
    assert.equal(existsSync(output), false)
  }
  assert.equal(series.manifestSha256, pestHash(readFileSync(series.manifest)))
  const planned = spawnSync(join(installed, 'drone'), ['mapping:plan', '--sorties', '--config', 'examples/survey-74wh.json',
    '--series', 'examples/survey-series.json', '--sitl-timing', 'docs/arducopter-sitl-crosshatch.json',
    '--bench', join(root, 'series'), '--bench-sha256', series.manifestSha256],
  { cwd: installed, encoding: 'utf8', timeout: 30000 })
  assert.equal(planned.status, 2, planned.stderr)
  const comparison = JSON.parse(planned.stdout)
  assert.deepEqual(comparison.bench.concerns, ['short-series', 'missing-pi-health'])
  assert.equal(comparison.bench.requiredFrames, 134)
  assert.equal(comparison.bench.maxExposureGapMs, series.maxExposureGapMs)
  assert.equal(comparison.bench.physicalTimingVerified, false)
  assert.equal(comparison.series.cadenceVerified, false)
  const index = JSON.parse(readFileSync(series.manifest, 'utf8'))
  assert.equal(index.frames.length, 3)
  let total = 0
  for (const [i, frame] of index.frames.entries()) {
    const folder = join(root, 'series', 'frame-' + String(i + 1).padStart(3, '0'))
    const metadata = readFileSync(join(folder, 'manifest.json'))
    assert.equal(frame.manifestSha256, pestHash(metadata))
    const manifest = JSON.parse(metadata.toString())
    const original = readFileSync(join(folder, 'capture.json'))
    assert.equal(manifest.captureSha256, pestHash(original))
    assert.equal(JSON.parse(original.toString()).command.sequence, i + 1)
    assert.equal(manifest.imageSha256, pestHash(readFileSync(join(folder, 'image.png'))))
    assert.equal(manifest.jpegSha256, pestHash(readFileSync(join(folder, 'capture.jpg'))))
    assert.equal(manifest.calibrationSha256, pestHash(readFileSync(join(folder, 'calibration.json'))))
    total += frame.bytes
  }
  assert.equal(series.bytes, total + readFileSync(series.manifest).length)
  assert(series.bytes <= series.budgetBytes)
  writeFileSync(join(root, 'campaign.json'), JSON.stringify({
    profile: 'plane-registration-v1', routeSha256: pestHash(readFileSync(route)), geometry: 'declared-flat-undistorted',
    independence: 'declared-held-out', calibrationId: calibration.id, toleranceMm: 20, maxVisitSpanMs: 1000, visits,
  }))
  const maps = run('mapping:register', route, 'campaign.json', 'maps')
  assert.equal(maps.unknownPixels, 0)
  const result = run('farming:scout', 'maps', maps.manifestSha256, '1796172801000', 'scout')
  assert.equal(result.currentAlerts, 1)
  assert.equal(result.pestVerified, false)
  assert.equal(result.treatmentAuthorized, false)
  const report = JSON.parse(readFileSync(join(root, 'scout/report.json'), 'utf8'))
  assert.equal(report.source, 'synthetic')
  assert.equal(report.alerts[0].beforeCells, 4)
  assert.equal(report.alerts[0].afterCells, 8)
  assert.deepEqual(report.timeline[1].patches[0].cells.toSorted((a: number, b: number) => a - b), [40, 41, 42, 43, 52, 53, 54, 55])
}
