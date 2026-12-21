// Celikkan et al., WeedsGalore (CC BY 4.0). See docs/mapping.md.
// Camera data only. The strips, coordinates and clocks below are artificial.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createImageData, encode } from 'ts-images'
import { pestHash } from '../resources/functions/drone/agriculture/pests'
import { checkPng } from '../resources/functions/drone/mapping/photo'
import { weedsGalore } from './weedsgalore'
import base from '../examples/pests/route.json'

const [, , archive, root] = process.argv
assert(archive && root && process.argv.length === 4, 'Supply WeedsGalore ZIP and a fresh private directory')
const { digest, entry, plane } = await weedsGalore(archive)
const names = ['train', 'val', 'test'].flatMap(split => entry('splits/' + split + '.txt').toString().trim().split(/\r?\n/)).sort()
assert.equal(names.length, 156)
assert.equal(new Set(names).size, names.length)
mkdirSync(root, { mode: 0o700 })
const plan = { ...base, field: 'storage-only', source: 'benchmark', crop: 'maize', width: 13, height: 12, cellMm: 5000 }
const route = JSON.stringify(plan)
const sizes: number[] = []
const images = [], triggers = []
for (const [i, name] of names.entries()) {
  assert(/^2023-\d\d-\d\d_\d{4}$/.test(name))
  const rgb = await Promise.all(['R', 'G', 'B'].map(channel => plane(name.slice(0, 10) + '/images/' + name + '_' + channel + '.png', 16)))
  const raster = createImageData(600, 480, { hasAlpha: true, bitDepth: 8 })
  for (let j = 0; j < 600 * 480; j++) {
    for (let k = 0; k < 3; k++) raster.data[j * 4 + k] = rgb[k]![j + 600 * 60]!
    raster.data[j * 4 + 3] = 255
  }
  const bytes = Buffer.from(await encode(raster, 'png'))
  checkPng(bytes)
  sizes.push(bytes.length)
  const ids = { captureId: 'sample-' + i, triggerId: 'storage-' + i, capturedAtMs: 1000 + i }
  writeFileSync(join(root, ids.captureId + '.png'), bytes)
  function mark(x: number, y: number) {
    const eastMm = plan.westMm + i % 13 * plan.cellMm + x
    const northMm = plan.northMm - Math.floor(i / 13) * plan.cellMm - y
    return { id: 'p-' + eastMm + '-' + northMm, eastMm, northMm, boundMm: 1, x: 50 + x / 10, y: 40 + y * 0.08 }
  }
  const control = [mark(0, 0), mark(5000, 0), mark(5000, 5000), mark(0, 5000)]
  const checks = [mark(500, 500), mark(4500, 500), mark(2500, 4500)]
  triggers.push({ ...ids, imageSha256: pestHash(bytes) })
  images.push({ ...ids, registration: { control, checks } })
}
const campaign = { profile: 'plane-registration-v2', routeSha256: pestHash(route), geometry: 'declared-flat-undistorted',
  independence: 'declared-held-out', calibrationId: 'storage-only', toleranceMm: 20, maxVisitSpanMs: 1000,
  visits: [{ sequence: 0, visitId: 'storage', triggers, images }] }
writeFileSync(join(root, 'route.json'), route)
writeFileSync(join(root, 'campaign.json'), JSON.stringify(campaign))
const total = sizes.reduce((a, b) => a + b, 0)
console.log(JSON.stringify({ digest, width: 600, height: 480, photos: sizes.length, total, smallest: Math.min(...sizes),
  largest: Math.max(...sizes), mean: Math.round(total / sizes.length), georeferenced: false }))
