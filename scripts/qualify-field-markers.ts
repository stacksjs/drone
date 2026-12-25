import assert from 'node:assert/strict'
import { runSpawnSync as spawnSync } from './lib/bounded-spawn'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { encode } from 'ts-images'
import { markerSheet } from './field-marker-sheet'

assert(process.argv.length === 4, 'Supply the compiled drone executable and a new directory')
const executable = resolve(process.argv[2]!), root = resolve(process.argv[3]!)
mkdirSync(root, { mode: 0o700 })
for (let start = 0; start < 608; start += 16) {
  const ids = Array.from({ length: 16 }, (_, i) => start + i)
  const name = 'field-' + String(start).padStart(3, '0') + '-' + String(start + 15).padStart(3, '0')
  const bytes = await encode(markerSheet(ids, 4), 'png')
  writeFileSync(join(root, name + '.png'), bytes, { flag: 'wx' })
  const result = spawnSync(executable, ['mapping:markers', name + '.png'], { cwd: root, encoding: 'utf8', timeout: 30000 })
  assert.equal(result.status, 0, result.stderr)
  const scan = JSON.parse(result.stdout)
  assert.equal(scan.family, 'field-6-v1')
  assert.equal(scan.status, 'review')
  assert.equal(scan.registrationAllowed, false)
  assert.equal(scan.sha256, createHash('sha256').update(bytes).digest('hex'))
  assert.deepEqual(scan.duplicates, [])
  assert.deepEqual(scan.readings, ids.map((code, i) => ({
    code, x: 36 + 72 * (i % 4), y: 36 + 72 * Math.floor(i / 4), oneCellAlternatives: [],
  })))
  writeFileSync(join(root, name + '.json'), JSON.stringify(scan, null, 2) + '\n', { flag: 'wx' })
}
writeFileSync(join(root, 'README.txt'), `Field 6 v1 bench exercise

Each PNG contains 16 synthetic targets. Read left to right across each
row, starting at the first ID in the filename. Keep the white margins.
The matching JSON records the exact PNG hash and expected pixel centres.

Print one sheet without mirroring. Photograph it on the bench. Record
visible IDs and centres independently before scanning. Use the corrected
RGB or RGBA PNG and keep any masked pixels transparent. For this test
each black square frame should span about 32 to 80 image pixels.

Run ./drone mapping:markers photo.png from the offline installation.
Compare each reported ID and position with the manual observations.
Expect different pixel coordinates and a different hash on a new photo.
Retain misses, duplicates, wrong IDs and unreadable images. Repeat with
rotation, glare, shadows and one partly covered target.

These are review candidates. They cannot establish surveyed coordinates,
map accuracy, placement requirements or permission to fly.
`, { flag: 'wx' })
console.log('Verified 38 synthetic sheets with 608 distinct IDs and pixel centres')
