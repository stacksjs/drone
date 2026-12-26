import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runSpawnSync } from './lib/bounded-spawn'

// Exact eo-learn TestEOPatch release only. No generic NPY decoder or pickle support.
assert(process.argv.length >= 4 && process.argv.length <= 5, 'Usage: bun scripts/benchmark-index-change.ts <input-dir> <output-dir> [cli-path]')
const directory = resolve(process.argv[2]!)
const output = resolve(process.argv[3]!)
const command = process.argv[4] ? resolve(process.argv[4]) : './buddy'
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
function pinned(name: string, digest: string) {
  const bytes = readFileSync(join(directory, name))
  assert.equal(hash(bytes), digest, name)
  return bytes
}
const bands = pinned('BANDS-S2-L1C.npy', '796ee42209841161e890201169840787ff8cee874b9e2026fae7c7dcbba36122').subarray(128)
const valid = pinned('IS_VALID.npy', 'eff39a253c738b3a4edc67d046ec91a2df8713d72617e0c7ec7e3caa97ef8ae8').subarray(128)
const published = pinned('NDVI.npy', '3e2d1dd4be6d1f05a5add7fdbd57a38583950515aea452fd5bbebc601ed18513').subarray(128)
const times: string[] = JSON.parse(pinned('timestamps.json', '53ffda3a3ebd6814d4d2e254f1d070b2779340f621faf08cccd5553c788ed861').toString())
const bounds = JSON.parse(pinned('bbox.geojson', '85580a29be4aed6278b2a6f1ddb64a0b9b2ef68996615ba172844b281a51ed2c').toString())
const [[westM, southM], [, northM], [eastM]] = bounds.coordinates[0]
const width = 100, height = 101, size = width * height
const pitchM = (eastM - westM) / width, rowPitchM = (northM - southM) / height
mkdirSync(output, { mode: 0o700 })
const visits = times.map((time, frame) => {
  const visit = 's2-' + time.slice(0, 10) + '-' + frame
  const folder = join(output, visit)
  mkdirSync(folder)
  function band(name: string, position: number) {
    const bytes = Buffer.alloc(size * 4)
    for (let i = 0; i < size; i++) {
      const pixel = frame * size + i
      bytes.writeFloatLE(valid[pixel] ? bands.readFloatLE(4 * (13 * pixel + position)) : -9999, 4 * i)
    }
    writeFileSync(join(folder, name + '.f32'), bytes)
    return hash(bytes)
  }
  const metadata = join(folder, 'input.json')
  writeFileSync(metadata, JSON.stringify({
    profile: 'paired-index-f32le-v2', source: 'benchmark', visit, grid: 'declared-registered-north-up',
    bands: 'declared-common-linear-scale', width, height, westM, northM, pitchM, rowPitchM,
    crs: 'EPSG:32633', noData: -9999, redSha256: band('red', 3), nirSha256: band('nir', 7),
  }) + '\n')
  return metadata
})

let maximumError = 0, checked = 0, refused = 0, matchedPixels = 0
for (let i = 1; i < visits.length; i++) {
  const target = join(output, 'pair-' + i)
  const run = runSpawnSync(command, ['agriculture:index', visits[i]!, target, '--blocks', '10', '--baseline', visits[i - 1]!], { timeout: 120_000 })
  let a = 0, b = 0, sumA = 0, sumB = 0, paired = 0, sum = 0
  const expected = []
  for (let j = i * size; j < (i + 1) * size; j++) {
    const k = j - size, before = published.readFloatLE(4 * k), after = published.readFloatLE(4 * j)
    if (valid[k]) { a++; sumA += before }
    if (valid[j]) { b++; sumB += after }
    if (valid[k] && valid[j]) { paired++; sum += after - before; expected.push(after - before) }
    else expected.push(null)
  }
  if (!paired) {
    assert.equal(run.status, 1, run.stderr)
    assert.match(run.stderr, /Index unavailable/)
    assert(!existsSync(target))
    refused++
    continue
  }
  assert.equal(run.status, paired === size ? 0 : 2, run.stderr)
  const report = JSON.parse(run.stdout)
  assert.deepEqual([report.observed, report.baselineOnly, report.currentOnly, report.neither], [paired, a - paired, b - paired, size - a - b + paired])
  assert(Math.abs(report.mean - sum / paired) < 3e-7)
  const bytes = readFileSync(join(target, 'change.tif'))
  const tags = new Map<number, number>()
  const ifd = bytes.readUInt32LE(4)
  for (let k = 0; k < bytes.readUInt16LE(ifd); k++) {
    const at = ifd + 2 + 12 * k
    tags.set(bytes.readUInt16LE(at), bytes.readUInt32LE(at + 8))
  }
  const scale = tags.get(33550)!, origin = tags.get(33922)!
  assert(Math.abs(bytes.readDoubleLE(origin + 24) + width * bytes.readDoubleLE(scale) - eastM) < 1e-8)
  assert(Math.abs(bytes.readDoubleLE(origin + 32) - height * bytes.readDoubleLE(scale + 8) - southM) < 1e-8)
  expected.forEach((value, pixel) => {
    const actual = bytes.readFloatLE(tags.get(273)! + 4 * pixel)
    if (value === null) assert(Number.isNaN(actual))
    else maximumError = Math.max(maximumError, Math.abs(actual - value))
  })
  assert(maximumError < 3e-7)
  checked++
  matchedPixels += paired
  const separate = sumB / b - sumA / a
  if (separate * report.mean < 0)
    console.log(JSON.stringify({ i, separate, change: report.mean, paired, blocks: report.blocks, before: times[i - 1], after: times[i] }))
}
assert.deepEqual([checked, refused], [35, 32])
console.log(JSON.stringify({ checked, refused, matchedPixels, maximumError }))
