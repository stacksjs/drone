import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

const sha = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')
export const width = 4056, height = 3040
function chunk(kind: string, data: Buffer) {
  const buffer = Buffer.alloc(data.length + 12)
  buffer.writeUInt32BE(data.length)
  buffer.write(kind, 4)
  data.copy(buffer, 8)
  buffer.writeUInt32BE(crc32(buffer.subarray(4, -4)), buffer.length - 4)
  return buffer
}

function photo(visit: number) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  const rows = Buffer.alloc(height * (width * 3 + 1))
  let seed = 42 + visit
  for (let y = 0; y < height; y++) {
    let index = y * (width * 3 + 1) + 1
    for (let x = 0; x < width; x++) {
      // Independent rectangular loss grows from four to eight square metres.
      const bare = y >= 1220 && y < 1820 && x >= 1428 && x < 1428 + visit * 600
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      rows[index++] = bare ? 170 : 47
      rows[index++] = (bare ? 80 : 145) + (seed >>> 27)
      rows[index++] = 55
    }
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 1 })), chunk('IEND', Buffer.alloc(0))])
}

export function generateSurvey(root: string, examples: string) {
  const route = JSON.parse(readFileSync(join(examples, 'pests/route.json'), 'utf8'))
  assert.equal(route.source, 'synthetic')
  const plan = JSON.stringify({ ...route, samplesPerSide: 64, repeatChecks: { minLocations: 3, maxShiftMm: 20 } })
  writeFileSync(join(root, 'route.json'), plan)
  function point(x: number, y: number) {
    return { id: 'p-' + x + '-' + y, eastMm: 500000000 + x * 1000, northMm: 4100000000 - y * 1000,
      x: 228 + x * 300, y: 320 + y * 300, boundMm: 2 }
  }
  const registration = { control: [point(0, 0), point(12, 0), point(12, 8), point(0, 8)],
    checks: [point(2, 2), point(10, 2), point(6, 6)] }
  let pngBytes = 0
  const visits = [0, 1, 2].map(sequence => {
    // Each PNG needs a full RGB raster and compression buffers. Release the
    // previous visit before allocating the next one on memory-limited builders.
    if (sequence) Bun.gc(true)
    const bytes = photo(sequence)
    pngBytes += bytes.length
    const image = { captureId: 'frame-' + sequence, triggerId: 'event-' + sequence, capturedAtMs: 1796000000000 + sequence * 86400000 }
    writeFileSync(join(root, image.captureId + '.png'), bytes)
    return { sequence, visitId: 'visit-' + sequence, triggers: [{ ...image, imageSha256: sha(bytes) }], images: [{ ...image, registration }] }
  })
  writeFileSync(join(root, 'campaign.json'), JSON.stringify({ profile: 'plane-registration-v1', routeSha256: sha(plan),
    geometry: 'declared-flat-undistorted', independence: 'declared-held-out', calibrationId: 'synthetic', toleranceMm: 20, maxVisitSpanMs: 0, visits }))
  return pngBytes
}

// Original Linux ARM64 output for this deterministic three-visit fixture.
export const surveyFiles = {
  'maps/manifest.json': '4f3f03ef3db694e6cce24118937e4d42bbc179c66e4e70ab6e7635c048dce5bc',
  'scout/survey.csv': 'c35972142f45bed4047d1a56b166800ad323ef0a65753a4ce17a34a755f34fa0',
  'scout/report.json': 'f2ab25705addbb7fe29e29eabf135b882a51dd2fcafe8e12676b63877a128c50',
  'scout/blind/checks.csv': '926855df73f933372d3ebfae0321411f1f35bb3892b8d8483f1fc3e988981253',
}

interface Registration { manifestSha256: string, unknownPixels: number, checkpoints: { repeatedLocations: number } }

export function checkRegistration(maps: Registration) {
  // Keep the pre-optimization ARM64 evidence fixed, including the full
  // registered artifact inventory and the resulting scouting survey.
  assert.equal(maps.manifestSha256, surveyFiles['maps/manifest.json'])
  assert.equal(maps.unknownPixels, 0)
  assert.equal(maps.checkpoints.repeatedLocations, 3)
}

export function checkSurvey(maps: Registration,
  review: {
    surveySha256: string, alignment: { passed: boolean }, currentAlerts: number, unknownCells: number,
    pestVerified: boolean, treatmentAuthorized: boolean, source: string, pending: number,
    registration: { manifestSha256: string, verifiedFiles: number, physicalAccuracyVerified: boolean },
  },
  report: { timeline: { patches: { cells: number[] }[] }[] }) {
  checkRegistration(maps)
  assert.equal(review.surveySha256, surveyFiles['scout/survey.csv'])
  assert.equal(review.source, 'synthetic')
  assert.equal(review.pestVerified, false)
  assert.equal(review.treatmentAuthorized, false)
  assert.equal(review.pending, 1)
  assert.equal(review.registration.manifestSha256, maps.manifestSha256)
  assert.equal(review.registration.verifiedFiles, 18)
  assert.equal(review.registration.physicalAccuracyVerified, false)
  assert.equal(review.alignment.passed, true)
  assert.equal(review.currentAlerts, 1)
  assert.equal(review.unknownCells, 0)
  assert.deepEqual(report.timeline.map(visit => visit.patches.map(p => p.cells)), [
    [[40, 41, 52, 53]], [[40, 41, 42, 43, 52, 53, 54, 55]],
  ])
}
