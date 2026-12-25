import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runSpawnSync, runSpawnSyncBuffer } from './lib/bounded-spawn'

// Pinned FIELDimageR multispectral tutorial. libtiff expands the original
// strips. Both extracted plane hashes must match before invoking Drone.
const root = resolve(process.argv[2]!)
const original = join(root, 'EX1_5Band.tif'), work = join(root, 'field-index')
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const sourceSha256 = hash(readFileSync(original))
assert.equal(sourceSha256, 'fcba4510d099438ccd76a339a7942d20845479bc1844fc59276640303e0ae89d')
mkdirSync(work, { mode: 0o700 })
const planes = join(work, 'planes.tif')
const decode = runSpawnSyncBuffer('tiffcp', ['-c', 'none', '-p', 'separate', '-r', '1', '-L', original, planes], { stdio: 'inherit', timeout: 120_000 })
if (decode.error) throw decode.error
assert.equal(decode.status, 0)
const bytes = readFileSync(planes)
const width = 1492, height = 4231, length = width * height * 4
const red = bytes.subarray(8, 8 + length), nir = bytes.subarray(8 + 4 * length, 8 + 5 * length)
const redSha256 = hash(red), nirSha256 = hash(nir)
assert.equal(redSha256, '9eb9f441c06d7b501d85fd96ff9f79f891845b428f4e7311456e575f1dded197')
assert.equal(nirSha256, '2f538c8c20382e3cb0d7fad470906f6e48e44866d89a4fa39e906953b3bbf62f')
writeFileSync(join(work, 'red.f32'), red)
writeFileSync(join(work, 'nir.f32'), nir)
const metadata = join(work, 'input.json')
writeFileSync(metadata, JSON.stringify({
  profile: 'paired-index-f32le-v1', source: 'benchmark', visit: 'fieldimager-ex1',
  grid: 'declared-registered-north-up', bands: 'declared-common-linear-scale',
  width, height, westM: 296600.556237314, northM: 4888261.22574995, pitchM: 0.02,
  crs: 'EPSG:32616', noData: -3.4e38, redSha256, nirSha256,
}) + '\n')
const out = join(work, 'map')
const run = runSpawnSync('./buddy', ['agriculture:index', metadata, out, '--blocks', '100'], { timeout: 180_000 })
assert.equal(run.status, 2, run.stderr)
const report = JSON.parse(run.stdout)
const map = readFileSync(join(out, 'index.tif'))
assert.equal(hash(map), report.files.find((file: { path: string }) => file.path === 'index.tif').sha256)
const directory = map.readUInt32LE(4)
const fields = new Map<number, number>()
for (let i = 0; i < map.readUInt16LE(directory); i++) {
  const entry = directory + 2 + i * 12
  fields.set(map.readUInt16LE(entry), map.readUInt32LE(entry + 8))
}
assert.equal(fields.get(256), width)
assert.equal(fields.get(257), height)
assert.equal(fields.get(279), length)
assert.equal(fields.get(339), 3)
assert.equal(fields.get(42113), 0x006e616e)
const start = fields.get(273)!
assert.equal(start + length, map.length)
// Independent flat scan into 15 columns by 43 rows at 2 metres per block.
const blocks = Array.from({ length: 645 }, () => ({ count: 0, missing: 0, sum: 0 }))
let maximumError = 0, missing = 0
for (let i = 0; i < length; i += 4) {
  const block = blocks[Math.floor(i / (4 * width * 100)) * 15 + Math.floor((i / 4 % width) / 100)]!
  const r = red.readFloatLE(i), n = nir.readFloatLE(i), actual = map.readFloatLE(start + i)
  if (r < 0 || n < 0) {
    assert(Number.isNaN(actual))
    missing++
    block.missing++
  }
  else {
    assert(r > 0 && n > 0)
    const reference = 2 / (1 + r / n) - 1
    block.count++
    block.sum += reference
    maximumError = Math.max(maximumError, Math.abs(reference - actual))
  }
}
assert(maximumError <= 3e-8)
assert.equal(report.unknown, missing)
assert.equal(report.observed, width * height - missing)
const geojson = readFileSync(join(out, 'blocks.geojson'))
assert.equal(hash(geojson), report.files.find((file: { path: string }) => file.path === 'blocks.geojson').sha256)
const { features } = JSON.parse(geojson.toString())
assert.equal(features.length, blocks.length)
assert.deepEqual(report.blocks, { pixels: 100, rows: 43, columns: 15, complete: 632, partial: 10, missing: 3 })
const svg = readFileSync(join(out, 'blocks.svg'))
assert.equal(hash(svg), report.files.find((file: { path: string }) => file.path === 'blocks.svg').sha256)
assert.equal(svg.toString().match(/class="site"/g)?.length, blocks.length)
for (const [i, block] of blocks.entries()) {
  const p = features[i].properties
  assert.equal(p.row * 15 + p.column, i)
  assert.equal(p.observed, block.count)
  assert.equal(p.unknown, block.missing)
  assert.equal(p.status, !block.count ? 'missing' : block.missing ? 'partial' : 'complete')
  if (block.missing) assert.equal(p.mean, null)
  else assert(Math.abs(p.mean - block.sum / block.count) <= 3e-8)
}
assert.equal(features.at(-1).properties.observed + features.at(-1).properties.unknown, 92 * 31)
console.log(JSON.stringify({ sourceSha256, maximumError, report }, null, 2))
