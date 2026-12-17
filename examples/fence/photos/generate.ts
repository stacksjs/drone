// Independent pinhole fixture. Use analytic inverse projection for each pixel.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
function chunk(name: string, bytes: Buffer) {
  const out = Buffer.alloc(12 + bytes.length)
  out.writeUInt32BE(bytes.length)
  out.write(name, 4)
  bytes.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4)
  return out
}

async function visit(current: boolean, dir: string, triggers: Record<string, unknown>[], startMm: number, endMm: number) {
  const visitId = current ? 'today' : 'prior', images = []
  const focal = current ? 0.109 : 0.106, tilt = current ? 0.00008 : -0.00009
  for (let section = 1; section <= (current ? 3 : 4); section++) {
    const segment = 'span-0' + section, captureId = visitId + '-' + section, triggerId = 'shutter-' + captureId
    const capturedAtMs = (current ? 1796631200000 : 1796544800000) + section * 1000
    const header = Buffer.alloc(13)
    header.writeUInt32BE(960)
    header.writeUInt32BE(160, 4)
    header[8] = 8
    header[9] = 6
    const data = Buffer.alloc(3841 * 160)
    for (let y = 0; y < 160; y++) {
      const v = y + 0.5 - 80, scale = focal - tilt * v
      const south = v / scale
      for (let x = 0; x < 960; x++) {
        const distance = 4000 + (x + 0.5 - 480) / scale
        const gap = current && section === 1 && distance >= startMm && distance < endMm
        const hidden = current && section === 3 && distance >= 2000 && distance < 3000
        const rail = Math.abs(south) < 60 && !gap
        const shade = (x + y * 3 + section * 7) % 11
        const rgb = rail ? [210 + shade, 203, 180] : [62, 92 + shade, 50]
        data.set([...rgb, hidden ? 0 : 255], 3841 * y + 1 + 4 * x)
      }
    }
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(data)), chunk('IEND', Buffer.alloc(0))])
    await Bun.write(join(dir, captureId + '.png'), png)
    triggers.push({ captureId, triggerId, visitId, segment, capturedAtMs, imageSha256: sha(png) })
    function mark(distance: number, south: number) {
      const eastMm = 500000000 + (section - 1) * 8000 + distance, northMm = 4100000000 - south
      const scale = focal / (1 + tilt * south)
      return { id: 'p-' + eastMm + '-' + northMm, eastMm, northMm, x: 480 + (distance - 4000) * scale, y: 80 + south * scale, boundMm: 0 }
    }
    const control = [mark(0, -500), mark(8000, -500), mark(8000, 500), mark(0, 500)]
    const checks = [mark(1000, -300), mark(6500, -100), mark(4000, 350)]
    images.push({ segment, captureId, triggerId, capturedAtMs, registration: { control, checks } })
  }
  return { visitId, images }
}

export async function generateFencePhotos(dir: string, route: string, startMm: number, endMm: number) {
  const triggers: Record<string, unknown>[] = []
  const reference = await visit(false, dir, triggers, startMm, endMm)
  const current = await visit(true, dir, triggers, startMm, endMm)
  const campaign = {
    profile: 'top-rail-v1', routeSha256: sha(Buffer.from(route)),
    geometry: 'declared-rail-plane-undistorted', visibility: 'declared-alpha-masked',
    calibrationId: 'simulated-response', rowPitchMm: 40, toleranceMm: 2, errorDn: 3,
    triggers, reference, current,
  }
  await Bun.write(join(dir, 'campaign.json'), JSON.stringify(campaign, null, 2) + '\n')
}

if (import.meta.main)
  await generateFencePhotos(import.meta.dir, await Bun.file(join(import.meta.dir, '../route.json')).text(), 3000, 5000)
