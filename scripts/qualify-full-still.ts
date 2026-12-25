import assert from 'node:assert/strict'
import { runSpawnSync as spawnSync } from './lib/bounded-spawn'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createImageData, encode } from 'ts-images'
import { pestHash } from '../resources/functions/drone/agriculture/pests'
import { exampleVisionCalibration, exampleVisionValidation } from '../resources/functions/drone/vision/fixtures'
import { markerSheet } from './field-marker-sheet'

// Independent synthetic pinhole fixture. Never publish as measured calibration.
export function fullStillFixture() {
  const width = 4056, height = 3040
  const calibration = { ...exampleVisionCalibration(), cameraId: 'fixture-0', modeId: 'imx500-rgb888-4056x3040-10',
    evidence: 'declared-bench', intrinsics: { width, height, fx: 2500, fy: 2500, cx: 2028, cy: 1520, distortion: [0, 0, 0, 0, 0] },
    output: { width, height, crop: [0, 0, width, height] } }
  const pixels = [[1028, 770], [3028, 770], [1028, 2270], [3028, 2270], [1528, 1770], [2528, 1270]]
  const heldOut = exampleVisionValidation().map((sample, i) => ({ ...sample, pixel: pixels[i]! }))
  return { calibration, heldOut }
}

// Synthetic camera rotated to nadir with optical +X toward body -Y.
export function nadirStillFixture() {
  const { calibration, heldOut } = fullStillFixture()
  const { cx, cy, fx, fy } = calibration.intrinsics
  return {
    calibration: { ...calibration, extrinsics: {
      quaternionWxyz: [Math.SQRT1_2, 0, 0, -Math.SQRT1_2], translationM: [0, 0, .04],
    } },
    heldOut: heldOut.map(({ pixel, opticalDepthM: z, id }) => ({
      id, pixel, opticalDepthM: z, bodyPointM: [(pixel[1]! - cy) * z / fy, (cx - pixel[0]!) * z / fx, z + .04],
    })),
  }
}

export async function qualifyFullStill(cli: string, project: string) {
  assert.equal(process.platform, 'linux')
  const root = mkdtempSync(join(tmpdir(), 'full-still-'))
  const frame = join(root, 'scene.jpg'), lens = join(root, 'lens.json')
  const env = { HOME: root, DRONE_CAMERA_PYTHON: resolve('tests/fixtures/camera/still.py'),
    FIXTURE_CAMERA_COUNT: '1', FIXTURE_JPEG: frame }
  const capture = ['payloads:capture', '--driver', 'imx500', '--project', project, '--full-still', '--rectify', lens]
  function run(args: string[], expected = 0, stream = '') {
    const result = spawnSync(cli, args, { cwd: root, env: { ...env, FIXTURE_STREAM: stream }, encoding: 'utf8', timeout: 90000 })
    if (result.error) throw result.error
    assert.equal(result.status, expected, result.stderr)
    return expected === 1 ? result.stderr : JSON.parse(result.stdout)
  }
  try {
    writeFileSync(lens, JSON.stringify(fullStillFixture()))
    const image = createImageData(4056, 3040, { hasAlpha: true, bitDepth: 8 })
    image.data.fill(255)
    // Force the real transport well beyond the preview packet budget.
    let state = 1234
    for (let i = 0; i < 4056 * 400; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      image.data.fill(160 + (state >>> 26), 4 * i, 4 * i + 3)
    }
    const sheet = markerSheet([607], 1)
    for (let y = 0; y < 72; y++) image.data.set(sheet.data.subarray(288 * y, 288 * (y + 1)), 4 * ((1484 + y) * 4056 + 1992))
    const jpeg = await encode(image, 'jpeg')
    assert(jpeg.length > 524288 && jpeg.length <= 8388608, String(jpeg.length))
    writeFileSync(frame, jpeg)
    const schedule = JSON.stringify({ profile: 'imx500-schedule-v1', calibrationSha256: pestHash(readFileSync(lens)),
      flights: [{ flight: 16, directories: ['still', 'blank'] }] })
    writeFileSync(join(root, 'schedule.json'), schedule)
    const checkArgs = ['mapping:check-captures', 'schedule.json', pestHash(schedule), '--archive', 'checked']
    const files = run([...capture, '--output', 'still'])
    writeFileSync(join(root, 'still.receipt.json'), JSON.stringify(files))
    run(checkArgs, 1)
    assert(!existsSync(join(root, 'checked')))
    const manifest = JSON.parse(readFileSync(files.manifest, 'utf8'))
    assert.equal(manifest.camera.width, 4056)
    assert.equal(manifest.camera.height, 3040)
    assert.equal(manifest.camera.physicalFlightEnabled, false)
    assert.equal(files.sha256, pestHash(jpeg))
    assert.equal(files.corrected.captureSha256, pestHash(readFileSync(files.manifest)))
    assert.equal(files.corrected.calibrationSha256, pestHash(readFileSync(lens)))
    assert.equal(files.corrected.physicalAccuracyVerified, false)
    const prepared = run(['mapping:prepare-captures', lens, '16', '1', 'visit'])
    const slot = ['mapping:capture-slot', 'visit/schedule.json', prepared.scheduleSha256, '16', '1', '--project', project]
    const collected = run(slot)
    assert.equal(collected.physicalFlightEnabled, false)
    run(slot, 1)
    const copy = run(['mapping:check-captures', 'visit/schedule.json', prepared.scheduleSha256, '--archive', 'scheduled'])
    assert.equal(copy.verified, 1)
    const verifyArgs = ['mapping:verify-visit', 'scheduled', copy.archive.manifestSha256, '--schedule', 'visit/schedule.json']
    run(verifyArgs, 1)
    assert.equal(run([...verifyArgs, '--schedule-sha256', prepared.scheduleSha256]).scheduledSessions, true)
    writeFileSync(join(root, 'nadir.json'), JSON.stringify(nadirStillFixture()))
    const planned = run(['mapping:prepare-survey', join(project, 'examples/field-stills.json'),
      join(project, 'examples/field-plot.geojson'), 'nadir.json', 'planned'])
    assert.deepEqual(planned.counts, [80])
    assert.equal(planned.physicalFlightEnabled, false)
    const benchArgs = ['mapping:bench-survey', 'planned/schedule.json', planned.scheduleSha256, '1', '3', 'bench', '--project', project]
    const bench = run(benchArgs, 2)
    assert.equal(bench.frames, 3)
    assert(bench.concerns.includes('no-pi-readings') && bench.concerns.includes('short-batch'))
    assert.equal(bench.timing.intervalMs, 5484)
    assert.notEqual(bench.benchScheduleSha256, planned.scheduleSha256)
    assert(!existsSync(join(root, 'planned/flight-1-slot-1')))
    const timed = readFileSync(bench.manifest)
    assert.equal(pestHash(timed), bench.manifestSha256)
    const observations = JSON.parse(timed.toString()).observations
    assert.equal(observations.length, 3)
    for (const row of observations) {
      const saved = JSON.parse(readFileSync(join(root, 'bench/flight-1-slot-' + row.slot + '/capture.json'), 'utf8'))
      assert.equal(saved.requestId, row.requestId)
      assert.equal(saved.capturedAtMs, row.capturedAtMs)
      assert(row.finishedMs >= row.receivedAtMs)
    }
    run(benchArgs, 1)
    const moved = join(root, 'transferred-bench')
    renameSync(join(root, 'bench'), moved)
    const verify = ['mapping:verify-bench', 'planned/schedule.json', planned.scheduleSha256, moved]
    const benchReplay = run([...verify, bench.manifestSha256], 2)
    assert.equal(benchReplay.replayedFrames, 3)
    assert.deepEqual(benchReplay.timing, bench.timing)
    assert.deepEqual(benchReplay.concerns, bench.concerns)
    assert.equal(benchReplay.cadenceVerified, false)
    run([...verify, planned.scheduleSha256], 1)
    const edited = JSON.parse(timed.toString())
    edited.observations[0].jpegBytes++
    const altered = JSON.stringify(edited) + '\n'
    const transferred = join(moved, 'timing/manifest.json')
    writeFileSync(transferred, altered)
    run([...verify, pestHash(altered)], 1)
    edited.observations[0].jpegBytes--
    edited.concerns = []
    const cleared = JSON.stringify(edited) + '\n'
    writeFileSync(transferred, cleared)
    run([...verify, pestHash(cleared)], 1)
    writeFileSync(transferred, timed)
    writeFileSync(join(moved, 'flight-1-slot-1/corrected/image.png'), 'damaged')
    run([...verify, bench.manifestSha256], 1)
    const plannedSlot = ['mapping:capture-slot', 'planned/schedule.json', planned.scheduleSha256, '1', '80', '--project', project]
    assert.equal(run(plannedSlot).slot, 80)
    writeFileSync(join(root, 'planned/survey.geojson'), '{}')
    run(['mapping:capture-slot', 'planned/schedule.json', planned.scheduleSha256, '1', '79', '--project', project], 1)
    assert(!existsSync(join(root, 'planned/flight-1-slot-79.receipt.json')))
    // Exercise a complete two-slot visit, including transfer of the
    // original schedule and station map independently of the archive.
    const side = .000015
    writeFileSync(join(root, 'tiny.geojson'), JSON.stringify({ type: 'Polygon',
      coordinates: [[[-side, -side], [side, -side], [side, side], [-side, side], [-side, -side]]] }))
    const tiny = run(['mapping:prepare-survey', join(project, 'examples/field-stills.json'),
      'tiny.geojson', 'nadir.json', 'tiny'])
    assert.deepEqual(tiny.counts, [2])
    for (const slot of ['1', '2'])
      run(['mapping:capture-slot', 'tiny/schedule.json', tiny.scheduleSha256, '1', slot, '--project', project])
    const complete = run(['mapping:check-captures', 'tiny/schedule.json', tiny.scheduleSha256, '--archive', 'transferred'])
    assert.equal(complete.verified, 2)
    const verifySurvey = ['mapping:verify-visit', 'transferred', complete.archive.manifestSha256,
      '--schedule', 'tiny-copy.json', '--schedule-sha256', tiny.scheduleSha256]
    writeFileSync(join(root, 'tiny-copy.json'), readFileSync(join(root, 'tiny/schedule.json')))
    const survey = readFileSync(join(root, 'tiny/survey.geojson'))
    rmSync(join(root, 'tiny'), { recursive: true })
    run(verifySurvey, 1)
    writeFileSync(join(root, 'survey.geojson'), survey)
    assert.equal(run(verifySurvey).surveySha256, tiny.surveySha256)
    const review = run(['mapping:markers', files.corrected.image])
    assert.equal(review.sha256, files.corrected.imageSha256)
    assert.equal(review.registrationAllowed, false)
    assert.deepEqual(review.readings, [{ code: 607, x: 2028, y: 1520, oneCellAlternatives: [] }])
    // Use independent single-exposure sessions, including a field of view
    // with no marker. Review order does not establish acquisition timing.
    image.data.fill(255, 4 * 4056 * 400)
    writeFileSync(frame, await encode(image, 'jpeg'))
    const blank = run([...capture, '--output', 'blank'])
    writeFileSync(join(root, 'blank.receipt.json'), JSON.stringify(blank))
    const checked = run(checkArgs)
    assert.equal(checked.verified, 2)
    assert.equal(checked.archive.count, 2)
    assert.equal(run(['mapping:verify-visit', 'checked', checked.archive.manifestSha256]).count, 2)
    const frames = [
      { directory: 'still', manifestSha256: files.corrected.manifestSha256, expected: [607] },
      { directory: 'blank', manifestSha256: blank.corrected.manifestSha256, expected: [42] },
    ]
    const plan = JSON.stringify({ profile: 'field-6-visit-v1', frames })
    writeFileSync(join(root, 'plan.json'), plan)
    const visitArgs = ['mapping:marker-visit', 'plan.json', pestHash(plan)]
    run([...visitArgs, 'review'], 2)
    const report = JSON.parse(readFileSync(join(root, 'review/manifest.json'), 'utf8'))
    assert.equal(report.registrationAllowed, false)
    assert.equal(report.count, 2)
    assert.equal(report.discrepancies, 1)
    assert.deepEqual(report.frames[0].readings, review.readings)
    assert.deepEqual(report.frames[1].missing, [42])
    assert.equal(report.frames[1].imageSha256, blank.corrected.imageSha256)
    // Ground measurements here are synthetic and independent of the marker
    // reader. The same ground rectangle lies at different sensor columns.
    const route = resolve(project, 'examples/pests/route.json')
    const corners = [[0, 0], [12, 0], [12, 8], [0, 8], [2, 2], [6, 6], [10, 2]] as const
    const ground = ['pointId,role,crs,eastMm,northMm,boundMm']
    const marks = ['requestId,imageSha256,pointId,x,y']
    const exposures = ['requestId,exposureUtcMs']
    for (const [i, [x, y]] of corners.entries())
      ground.push(['mark-' + i, i < 4 ? 'control' : 'check', 'EPSG:32611', 500000000 + x * 1000, 4100000000 - y * 1000, 1].join(','))
    for (const [n, source] of [files.corrected, blank.corrected].entries()) {
      exposures.push([source.requestId, 1796000000000 + n * 3000].join(','))
      for (const [i, [x, y]] of corners.entries())
        marks.push([source.requestId, source.imageSha256, 'mark-' + i, 128 + n * 800 + x * 250, 520 + y * 250].join(','))
    }
    for (const [name, rows] of Object.entries({ marks, exposures, ground }))
      writeFileSync(join(root, name + '.csv'), rows.join('\n') + '\n')
    const worksheet = { profile: 'imx500-still-log-v1', routeSha256: pestHash(readFileSync(route)),
      geometry: 'declared-flat-undistorted', independence: 'declared-held-out', toleranceMm: 20, maxVisitSpanMs: 3000,
      visits: [{ visitId: 'field', sequence: 0, frames: frames.map(({ directory, manifestSha256 }) => ({ directory, manifestSha256 })) }] }
    writeFileSync(join(root, 'worksheet.json'), JSON.stringify(worksheet))
    const register = ['mapping:register', route, 'worksheet.json']
    const maps = run([...register, 'maps'])
    assert.equal(maps.images, 2)
    assert.equal(maps.unknownPixels, 0)
    assert.equal(maps.physicalAccuracyVerified, false)
    const sources = readFileSync(join(root, 'maps/field.sources16le'))
    assert.equal(sources.length, 36 * 24 * 2)
    for (let row = 0; row < 24; row++) for (let column = 0; column < 36; column++) {
      const x = (column + .5) * 250 / 3, y = 520 + (row + .5) * 250 / 3
      const margin = (left: number) => Math.min(x + left, 4056 - left - x, y, 3040 - y)
      assert.equal(sources.readUInt16LE(2 * (row * 36 + column)), margin(928) > margin(128) ? 2 : 1)
    }
    const verified = run(['mapping:verify', 'maps', maps.manifestSha256])
    assert.equal(verified.manifestSha256, maps.manifestSha256)
    const traced = run(['mapping:trace', 'maps', maps.manifestSha256, 'field', '0', '12', 'trace'])
    assert.equal(traced.point.photo.origin.frameSha256, blank.corrected.manifestSha256)
    assert.equal(traced.point.photo.origin.jpegSha256, blank.sha256)
    assert.equal(traced.point.photo.origin.requestId, blank.corrected.requestId)
    writeFileSync(blank.corrected.image, readFileSync(files.corrected.image))
    run([...register, 'invalid-maps'], 1)
    assert.equal(existsSync(join(root, 'invalid-maps')), false)
    run([...visitArgs, 'altered'], 1)
    assert.equal(existsSync(join(root, 'altered')), false)
    const failed = join(root, 'rejected')
    run([...capture, '--output', failed], 1, 'binned')
    assert.equal(existsSync(failed), false)
    assert.match(run([...capture, '--series', 'unexpected', '--frames', '2', '--output', failed], 1), /Full still requires/)
    assert.match(run(['payloads:capture', '--full-still', '--output', failed], 1), /Full still requires/)
    assert.match(run([...capture.filter(arg => arg !== '--full-still'), '--output', failed], 1), /Expected measured calibration/)
    assert.equal(existsSync(failed), false)
    return { synthetic: true, bench: bench.timing, plannedSlots: planned.expected, transferredSlots: complete.verified, jpegBytes: jpeg.length, width: review.width, height: review.height,
      readings: review.readings, mappedImages: maps.images, visitSourceBytes: report.sourceBytes, visitDiscrepancies: report.discrepancies, binnedRejected: true, registrationAllowed: review.registrationAllowed }
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}

if (import.meta.main) {
  assert(process.argv.length === 3, 'Supply a compiled Linux drone CLI')
  console.log(JSON.stringify(await qualifyFullStill(resolve(process.argv[2]!), process.cwd())))
}
