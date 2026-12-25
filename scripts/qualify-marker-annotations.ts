import assert from 'node:assert/strict'
import { runSpawnSync as spawnSync } from './lib/bounded-spawn'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pestHash } from '../resources/functions/drone/agriculture/pests'
import { codedSurvey } from '../resources/functions/drone/mapping/coded-survey'
import { scoreMarkers, summarizeMarkers } from '../resources/functions/drone/mapping/marker-annotations'
import { prepareStillCorrection } from '../resources/functions/drone/payloads/rectify'
import { markerSheet } from './field-marker-sheet'
import { fullStillFixture } from './qualify-full-still'
import { makeVisit } from './qualify-visit-archive'

assert(process.argv.length === 3, 'Supply the compiled CLI')
// Known placements before imaging. Neither the scanner nor the plan supplies
// the reference coordinates. Each trial covers all 608 distinct faces.
function challenge(condition: 'clean' | 'glare' | 'corner' | 'masked') {
  const scores = [], labels = []
  for (let first = 0; first < 608; first += 32) {
    const ids = Array.from({ length: 32 }, (_, i) => first + i)
    const { width, height, data } = markerSheet(ids, 8, 4)
    const pixels = new Uint8Array(data)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const u = x % 48, v = y % 48, offset = 4 * (y * width + x)
      if (condition === 'glare') {
        // Saturation at the highlight, fading linearly over eight pixels.
        const grey = Math.round(255 * Math.min(1, Math.max(0, (12 - Math.hypot(u - 18, v - 19)) / 8)))
        if (pixels[offset] === 0) pixels.fill(grey, offset, offset + 3)
      }
      if (condition === 'corner' && u + v < 30) pixels.fill(255, offset, offset + 3)
      if (condition === 'masked' && u === 24 && v === 24) pixels[offset + 3] = 0
    }
    const imageSha256 = pestHash(pixels)
    const marks = ids.map((code, i) => ({ code, x: 24 + 48 * (i % 8), y: 24 + 48 * Math.floor(i / 8) }))
    const scan = codedSurvey({ width, height, data: pixels }, 'field-6-v1')
    assert.equal(scan.registrationAllowed, false)
    const reference = { imageSha256, marks }
    labels.push(reference)
    scores.push(scoreMarkers(reference, { imageSha256, ...scan }))
  }
  const totals = summarizeMarkers(pestHash(JSON.stringify(labels)), scores)
  assert.equal(totals.scoredFrames, 19)
  assert.equal(totals.matches, condition === 'clean' ? 608 : 0)
  assert.equal(totals.matches + totals.missed, 608)
  assert.equal(totals.unmatchedReadings, 0)
  console.log(JSON.stringify({ synthetic: true, condition, matches: totals.matches, missed: totals.missed, maxErrorPx: totals.maxErrorPx }))
}
for (const condition of ['clean', 'glare', 'corner', 'masked'] as const) challenge(condition)

const root = mkdtempSync(join(tmpdir(), 'marker-annotation-'))
try {
  const correction = prepareStillCorrection(JSON.stringify(fullStillFixture()), true)
  const sheet = markerSheet([0, 607], 2)
  const { frames, path } = await makeVisit(root, 1, 'annotation', 255, { correction, paint(data) {
    for (let i = 0; i < 72; i++)
      data.set(sheet.data.subarray(i * 576, (i + 1) * 576), 4 * ((1484 + i) * 4056 + 1992))
  } })
  const plan = JSON.stringify({ profile: 'field-6-visit-v1', frames: [{ ...frames[0], expected: [0, 607] }] })
  writeFileSync(path, plan)
  const imageSha256 = pestHash(readFileSync(join(root, 'photo-0/corrected/image.png')))
  const input = join(root, 'annotations.json')
  const run = (cli: string, name: string, expected: number) => {
    const output = join(root, name)
    const result = spawnSync(cli, ['mapping:marker-visit', path, pestHash(plan), output, '--annotations', input],
      { encoding: 'utf8', timeout: 120000 })
    assert.equal(result.status, expected, result.stderr)
    if (expected === 1) {
      assert(!existsSync(output))
      assert.equal(result.stdout, '')
      return
    }
    const report = readFileSync(join(output, 'manifest.json'), 'utf8')
    assert.equal(pestHash(report), JSON.parse(result.stdout).manifestSha256)
    assert.deepEqual(readFileSync(join(output, 'annotations.json')), readFileSync(input))
    const parsed = JSON.parse(report)
    assert.equal(parsed.registrationAllowed, false)
    assert.equal(parsed.comparison.sourceSha256, pestHash(readFileSync(input)))
    assert.deepEqual(parsed.frames[0].missing, [])
    assert.deepEqual(parsed.frames[0].unexpected, [])
    return parsed
  }
  const compiled = resolve(process.argv[2]!)
  for (const swap of [false, true]) {
    const marks = [{ code: swap ? 607 : 0, x: 2028, y: 1520 }, { code: swap ? 0 : 607, x: 2100, y: 1520 }]
    writeFileSync(input, JSON.stringify({ profile: 'field-6-annotations-v1', frames: [
      { manifestSha256: frames[0]!.manifestSha256, imageSha256, marks },
    ] }))
    const report = run(compiled, 'compiled-' + swap, swap ? 2 : 0)
    assert.deepEqual(run('./buddy', 'source-' + swap, swap ? 2 : 0), report)
    assert.equal(report.comparison.matches, swap ? 0 : 2)
    assert.equal(report.comparison.maxErrorPx, swap ? 72 : 0)
    assert.equal(report.comparison.unmatchedReadings, swap ? 2 : 0)
    assert.deepEqual(report.frames[0].score.wrongAtCentre, swap ? [607, 0] : [])
    console.log(JSON.stringify({ synthetic: true, swap, comparison: report.comparison }))
  }
  writeFileSync(input, readFileSync(input, 'utf8').replace(imageSha256, pestHash('different')))
  run(compiled, 'changed', 1)
}
finally {
  rmSync(root, { recursive: true, force: true })
}
