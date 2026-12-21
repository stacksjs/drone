// Independent synthetic camera oracle. No registration or pest code is imported.
import { createHash } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import { join } from 'node:path'

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const dir = import.meta.dir
function chunk(name: string, bytes: Buffer) {
  const out = Buffer.alloc(12 + bytes.length)
  out.writeUInt32BE(bytes.length)
  out.write(name, 4)
  bytes.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4)
  return out
}
const routeSha256 = sha(await Bun.file(join(dir, '../pests/route.json')).bytes())
const visits = []
for (const [sequence, changed] of [[], [26, 27, 38, 68], [26, 27, 28, 38, 39, 40, 50, 51, 68, 69]].entries()) {
  const triggers = [], images = []
  for (const offset of [0, 4]) {
    const captureId = 'frame-' + sequence + '-' + offset, triggerId = 'shutter-' + sequence + '-' + offset
    const capturedAtMs = 1796000000000 + sequence * 259200000 + offset * 100
    const header = Buffer.alloc(13)
    header.writeUInt32BE(120)
    header.writeUInt32BE(120, 4)
    header[8] = 8
    header[9] = 2
    const data = Buffer.alloc(361 * 120)
    // Analytic inverse projection at each camera pixel centre.
    for (let y = 0; y < 120; y++) {
      for (let x = 0; x < 120; x++) {
        const v = y + 0.5 - 10, scale = 12 - v / 32
        const east = (x + 0.5 - 10) / scale + offset, south = v / scale
        const cell = Math.floor(south) * 12 + Math.floor(east)
        const shade = (x * 7 + y * 13 + sequence * 3) % 23
        const rgb = changed.includes(cell) ? [154 + shade, 105, 63] : [55, 120 + shade, 64]
        data.set(rgb, 361 * y + 1 + x * 3)
      }
    }
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(data)), chunk('IEND', Buffer.alloc(0))])
    await Bun.write(join(dir, captureId + '.png'), png)
    triggers.push({ captureId, triggerId, capturedAtMs, imageSha256: sha(png) })
    function point(x: number, y: number) {
      return {
        id: 'point-' + (x + offset) + '-' + y, eastMm: 500000000 + (x + offset) * 1000, northMm: 4100000000 - y * 1000,
        x: 10 + 12 * x / (1 + y / 32), y: 10 + 12 * y / (1 + y / 32), boundMm: 2,
      }
    }
    const control = [point(0, 0), point(8, 0), point(8, 8), point(0, 8)]
    const checks = [point(1, 2), point(6, 3), point(3, 7)]
    images.push({ captureId, triggerId, capturedAtMs, registration: { control, checks } })
  }
  visits.push({ sequence, visitId: 'visit-' + sequence, triggers, images })
}
const campaign = {
  profile: 'plane-registration-v1', routeSha256, geometry: 'declared-flat-undistorted', independence: 'declared-held-out',
  calibrationId: 'synthetic-lens', toleranceMm: 20, maxVisitSpanMs: 1000, visits,
}
await Bun.write(join(dir, 'campaign.json'), JSON.stringify(campaign, null, 2) + '\n')

// Same photos. Reserve three common locations along the overlap in the first
// two visits. In visit 1, opposite marking errors at the middle site differ
// by 30 mm. Visit 2 has no shared checks between its two photos.
const joins = structuredClone(campaign)
for (const visit of joins.visits.slice(0, 2)) {
  for (const [i, image] of visit.images.entries()) {
    for (const south of [1, 4, 7]) {
      const shift = visit.sequence === 1 && south === 4 ? (i === 0 ? .015 : -.015) : 0
      const east = 6 - 4 * i + shift
      image.registration.checks.push({
        id: 'join-' + south + '-' + i, eastMm: 500006000, northMm: 4100000000 - south * 1000,
        x: 10 + 12 * east / (1 + south / 32), y: 10 + 12 * south / (1 + south / 32), boundMm: 2,
      })
    }
  }
}
await Bun.write(join(dir, 'joins.json'), JSON.stringify(joins, null, 2) + '\n')
