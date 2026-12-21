import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
    return expected ? result.stderr : JSON.parse(result.stdout)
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
    const files = run([...capture, '--output', 'still'])
    const manifest = JSON.parse(readFileSync(files.manifest, 'utf8'))
    assert.equal(manifest.camera.width, 4056)
    assert.equal(manifest.camera.height, 3040)
    assert.equal(manifest.camera.physicalFlightEnabled, false)
    assert.equal(files.sha256, pestHash(jpeg))
    assert.equal(files.corrected.captureSha256, pestHash(readFileSync(files.manifest)))
    assert.equal(files.corrected.calibrationSha256, pestHash(readFileSync(lens)))
    assert.equal(files.corrected.physicalAccuracyVerified, false)
    const review = run(['mapping:markers', files.corrected.image])
    assert.equal(review.sha256, files.corrected.imageSha256)
    assert.equal(review.registrationAllowed, false)
    assert.deepEqual(review.readings, [{ code: 607, x: 2028, y: 1520, oneCellAlternatives: [] }])
    // Use independent single-exposure sessions, including a field of view
    // with no marker. Review order does not establish acquisition timing.
    image.data.fill(255, 4 * 4056 * 400)
    writeFileSync(frame, await encode(image, 'jpeg'))
    const blank = run([...capture, '--output', 'blank'])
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
    writeFileSync(blank.corrected.image, readFileSync(files.corrected.image))
    run([...visitArgs, 'altered'], 1)
    assert.equal(existsSync(join(root, 'altered')), false)
    const failed = join(root, 'rejected')
    run([...capture, '--output', failed], 1, 'binned')
    assert.equal(existsSync(failed), false)
    assert.match(run([...capture, '--series', 'unexpected', '--frames', '2', '--output', failed], 1), /Full still requires/)
    assert.match(run(['payloads:capture', '--full-still', '--output', failed], 1), /Full still requires/)
    assert.match(run([...capture.filter(arg => arg !== '--full-still'), '--output', failed], 1), /Expected measured calibration/)
    assert.equal(existsSync(failed), false)
    return { synthetic: true, jpegBytes: jpeg.length, width: review.width, height: review.height,
      readings: review.readings, visitSourceBytes: report.sourceBytes, visitDiscrepancies: report.discrepancies, binnedRejected: true, registrationAllowed: review.registrationAllowed }
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}

if (import.meta.main) {
  assert(process.argv.length === 3, 'Supply a compiled Linux drone CLI')
  console.log(JSON.stringify(await qualifyFullStill(resolve(process.argv[2]!), process.cwd())))
}
