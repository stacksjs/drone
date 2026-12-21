import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { decode } from 'ts-images'
import { pestHash } from '../resources/functions/drone/agriculture/pests'
import { registerRgbCampaign, verifyRgbJoins } from '../resources/functions/drone/mapping/registered-rgb'
import { sharedHomeSurvey } from './qualify-farm-optics'
import base from '../examples/pests/route.json'

// A piecewise constant field on a metre lattice. No output centre at 0.5 m
// spacing lies near a colour transition, even after camera pixel sampling.
function field(east: number, south: number) {
  const x = Math.floor(east), y = Math.floor(south)
  if (x < 0 || x >= 250 || y < 0 || y >= 400) return 0x815633
  if (x % 50 === 0 || y % 100 === 0) return 0xc8ae7a
  if ((x - 158) ** 2 + (y - 203) ** 2 < 240 || (x - 57) ** 2 + (y - 89) ** 2 < 90) return 0xb88845
  return 0x316b2f + ((x % 5) * 6 + Math.floor(y / 20)) * 256
}

function chunk(name: string, data: Buffer) {
  const out = Buffer.alloc(data.length + 12)
  out.writeUInt32BE(data.length)
  out.write(name, 4)
  data.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4)
  return out
}

function photo(west: number, north: number, dx: number, dy: number) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(640)
  header.writeUInt32BE(480, 4)
  header[8] = 8
  header[9] = 2
  const rows = Buffer.alloc(1921 * 480)
  for (let y = 0; y < 480; y++) for (let x = 0; x < 640; x++) {
    const rgb = field(west + (x + .5) * dx, north + (y + .5) * dy)
    rows.writeUIntBE(rgb, 1921 * y + 1 + x * 3, 3)
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 1 })), chunk('IEND', Buffer.alloc(0))])
}

export async function qualifyStripMap(root: string) {
  mkdirSync(root, { mode: 0o700 })
  const route = { ...base, width: 50, height: 80, cellMm: 5000, samplesPerSide: 10 }
  const text = JSON.stringify(route)
  const routePath = join(root, 'route.json'), campaign = join(root, 'campaign.json')
  writeFileSync(routePath, text)
  const frames: { bounds: { low: number, high: number }[] }[] = []
  const survey = sharedHomeSurvey('seven-loaded', half => frames.push(...half))
  assert.equal(survey.photos, 560)
  assert.equal(frames.length * survey.sites, survey.photos)
  const triggers = [], images = []
  let index = 0
  for (let strip = 0; strip < survey.sites; strip++) for (const { bounds } of frames) {
    const n = bounds[0]!, e = bounds[1]!
    const west = 125 + e.low, north = 400 - (strip + .5) * survey.blockNorthM - n.high
    const dx = (e.high - e.low) / 640, dy = (n.high - n.low) / 480
    const captureId = 'image-' + index, triggerId = 'event-' + index
    const png = photo(west, north, dx, dy)
    writeFileSync(join(root, captureId + '.png'), png)
    // Timestamps only order the fixture. No claim about real shutter cadence.
    const capturedAtMs = 1796000000000 + index * 1000
    index++
    triggers.push({ triggerId, captureId, capturedAtMs, imageSha256: pestHash(png) })
    function mark(a: number, b: number) {
      const eastMm = route.westMm + a, northMm = route.northMm - b
      return { id: 'p-' + eastMm + '-' + northMm, eastMm, northMm, boundMm: 1,
        x: (a / 1000 - west) / dx, y: (b / 1000 - north) / dy }
    }
    const left = Math.ceil(west * 1000) + 500, right = Math.floor((west + 640 * dx) * 1000) - 500
    const top = Math.ceil(north * 1000) + 500, bottom = Math.floor((north + 480 * dy) * 1000) - 500
    const control = [mark(left, top), mark(right, top), mark(right, bottom), mark(left, bottom)]
    const checks = []
    for (let a = Math.ceil((left + 1) / 20000) * 20000; a < right; a += 20000)
      for (let b = Math.ceil((top + 1) / 20000) * 20000; b < bottom; b += 20000) checks.push(mark(a, b))
    images.push({ triggerId, captureId, capturedAtMs, registration: { control, checks } })
  }
  writeFileSync(campaign, JSON.stringify({ profile: 'plane-registration-v2', routeSha256: pestHash(text),
    geometry: 'declared-flat-undistorted', independence: 'declared-held-out', calibrationId: 'ideal-strip',
    toleranceMm: 20, maxVisitSpanMs: 600000, visits: [{ sequence: 0, visitId: 'field', triggers, images }] }))
  const maps = join(root, 'maps')
  const receipt = await registerRgbCampaign(routePath, campaign, maps)
  assert.equal(receipt.unknownPixels, 0)
  const raster = await decode(readFileSync(join(maps, 'field.png')))
  assert.equal(raster.width, 500)
  assert.equal(raster.height, 800)
  const selected = readFileSync(join(maps, 'field.sources16le'))
  const rgba = Buffer.from(raster.data.buffer, raster.data.byteOffset, raster.data.byteLength)
  const winners = new Set<number>()
  for (let i = 0; i < 400000; i++) {
    const rgb = field((i % 500 + .5) / 2, (Math.floor(i / 500) + .5) / 2)
    assert.equal(rgba.readUInt32BE(i * 4), rgb * 256 + 255)
    const winner = selected.readUInt16LE(i * 2)
    assert(winner >= 1 && winner <= 560)
    winners.add(winner)
  }
  const { joins } = await verifyRgbJoins(maps, receipt.manifestSha256, 'field', 20000)
  assert.equal(winners.size, 560)
  assert.equal(receipt.physicalAccuracyVerified, false)
  assert.equal(joins.edges, 105949)
  assert.equal(joins.beyondReach, 0)
  assert.equal(joins.pairsOverTolerance, 0)
  return { source: 'synthetic', images: images.length, winners: winners.size, checkedPixels: 400000,
    manifestSha256: receipt.manifestSha256, edges: joins.edges, beyondReach: joins.beyondReach,
    pairsOverTolerance: joins.pairsOverTolerance, physicalAccuracyVerified: false }
}

if (import.meta.main) {
  assert(process.argv.length === 3, 'Supply a fresh private output directory')
  console.log(JSON.stringify(await qualifyStripMap(resolve(process.argv[2]!))))
}
