import type { CompletedArtifactEntry } from '../../artifacts/completed-directory'
import { campaignPhotos } from '../mapping/photo'
import { readMissionFile } from '../missions/files'
import { parseJsonSafe } from '../shared/browser-files'
import { collectGarbageIfAvailable } from '../shared/gc'
import type { FenceSegment } from './fence'
import { fenceByteLimit, fenceDigest, fenceRoute } from './fence'
import { id, int, record } from './patrol-input'

function invalid(): never { throw new TypeError('Invalid fence photographs') }

type Photo = Awaited<ReturnType<ReturnType<typeof campaignPhotos>>>

// Sample the centre of each column along the directed rail. Rows run from
// the left flank across the centre band to the right flank.
function extract(segment: FenceSegment, photo: Photo, pitch: number, tolerance: number) {
  const { from, to, width } = segment
  const dx = to.eastMm - from.eastMm, dy = to.northMm - from.northMm
  const length = Math.hypot(dx, dy), unit = Math.min(length / width, pitch)
  const { plane, raster, channels } = photo
  const bytes = Buffer.alloc(width * 10)
  const pixel = { u: 0, v: 0, x: 0, y: 0, margin: 0 }
  const centre = { eastMm: 0, northMm: 0 }
  let maxOffsetMm = 0, visible = 0
  for (let x = 0; x < width; x++) {
    const t = (x + 0.5) / width
    let supported = true, offset = 0
    for (let row = 0; row < 9; row++) {
      const across = (4 - row) * pitch / length
      const east = from.eastMm + dx * t - dy * across, north = from.northMm + dy * t + dx * across
      if (!plane.sampleInto(east, north, pixel)) { supported = false; break }
      const i = (pixel.y * raster.width + pixel.x) * channels
      const red = raster.data[i]!, green = raster.data[i + 1]!, blue = raster.data[i + 2]!
      if ((channels === 4 && raster.data[i + 3] !== 255) || Math.min(red, green, blue) === 0 || Math.max(red, green, blue) === 255) {
        supported = false
        break
      }
      plane.pixelCentreInto(pixel.x, pixel.y, centre)
      offset = Math.max(offset, Math.hypot(centre.eastMm - east, centre.northMm - north))
      bytes[row * width + x] = Math.round((red + 2 * green + blue) / 4)
    }
    if (!supported) continue
    bytes[9 * width + x] = 1
    visible++
    maxOffsetMm = Math.max(maxOffsetMm, offset)
  }
  // The existing comparison rejects a pair at half a sample of combined
  // displacement. Include nearest-pixel displacement in the declared budget.
  const registrationMilliPx = Math.ceil(1000 * (tolerance + maxOffsetMm) / unit)
  if (!Number.isSafeInteger(registrationMilliPx) || registrationMilliPx > 1000000) invalid()
  return { bytes, visible, maxOffsetMm, registrationMilliPx }
}

export async function extractFencePhotos(routeText: string, campaignPath: string) {
  const route = fenceRoute(routeText)
  const text = await readMissionFile(campaignPath, { maxBytes: fenceByteLimit, preserveBom: true })
  const input = record(parseJsonSafe(text, invalid), 'profile routeSha256 geometry visibility calibrationId rowPitchMm toleranceMm errorDn triggers reference current')
  if (input.profile !== 'top-rail-v1' || input.routeSha256 !== route.routeSha256 || input.geometry !== 'declared-rail-plane-undistorted'
    || input.visibility !== 'declared-alpha-masked' || !Array.isArray(input.triggers) || !input.triggers.length
    || input.triggers.length > 2 * route.segments.size) invalid()
  const calibrationId = id(input.calibrationId), pitch = int(input.rowPitchMm, 1, 1000)
  const tolerance = int(input.toleranceMm, 1, 1000), errorDn = int(input.errorDn, 0, 255)
  const readPhoto = campaignPhotos(campaignPath, tolerance)
  const triggers = new Map<string, { visitId: string, segment: string, captureId: string, capturedAtMs: number, sha256: string }>()
  const captures = new Set<string>(), hashes = new Set<string>()
  for (const entry of input.triggers) {
    const trigger = record(entry, 'triggerId visitId segment captureId capturedAtMs imageSha256')
    const key = id(trigger.triggerId), captureId = id(trigger.captureId), sha256 = trigger.imageSha256
    if (triggers.has(key) || captures.has(captureId) || typeof sha256 !== 'string' || hashes.has(sha256)) invalid()
    captures.add(captureId)
    hashes.add(sha256)
    triggers.set(key, { visitId: id(trigger.visitId), segment: id(trigger.segment), captureId, capturedAtMs: int(trigger.capturedAtMs, 0, 8640000000000000), sha256 })
  }
  const campaignSha256 = fenceDigest(text)
  const entries: CompletedArtifactEntry[] = [{ path: 'photos/campaign.json', contents: text }]
  const evidence: Record<string, unknown>[] = []
  let decodedBytes = 0
  async function visit(value: unknown) {
    const raw = record(value, 'visitId images')
    const visitId = id(raw.visitId), seen = new Set<string>(), views = []
    if (!Array.isArray(raw.images) || raw.images.length > route.segments.size) invalid()
    for (const item of raw.images) {
      const image = record(item, 'segment captureId triggerId capturedAtMs registration')
      const segment = route.segments.get(id(image.segment)) ?? invalid()
      const triggerId = id(image.triggerId), log = triggers.get(triggerId) ?? invalid()
      if (seen.has(segment.segment) || log.visitId !== visitId || log.segment !== segment.segment
        || log.captureId !== image.captureId || log.capturedAtMs !== image.capturedAtMs) invalid()
      seen.add(segment.segment)
      triggers.delete(triggerId)
      const filename = log.captureId + '.png'
      const photo = await readPhoto(filename, log.sha256, image.registration)
      const { bytes, visible, maxOffsetMm, registrationMilliPx } = extract(segment, photo, pitch, tolerance)
      decodedBytes += photo.raster.data.byteLength
      const alignmentId = 'a-' + fenceDigest(JSON.stringify([campaignSha256, visitId, triggerId])).slice(0, 62)
      views.push({
        segment: segment.segment, captureId: log.captureId, capturedAtMs: log.capturedAtMs,
        calibrationId, alignmentId, registrationMilliPx, errorDn, sha256: fenceDigest(bytes), strip: bytes.toString('base64'),
      })
      entries.push({ path: 'photos/' + filename, contents: photo.bytes })
      evidence.push({
        triggerId, alignmentId, ...log, ...photo.size, visible, maxOffsetMm,
        registrationMilliPx, maxControl: photo.plane.maxControl, residuals: photo.plane.residuals,
      })
      if (decodedBytes >= 16 * 1024 * 1024) {
        collectGarbageIfAvailable()
        decodedBytes = 0
      }
    }
    return JSON.stringify({ routeSha256: route.routeSha256, visitId, views }) + '\n'
  }
  const prior = await visit(input.reference), today = await visit(input.current)
  if (triggers.size) invalid()
  const summary = { profile: input.profile, campaignSha256, images: captures.size, physicalAlignmentVerified: false }
  entries.push({ path: 'extraction.json', contents: JSON.stringify({ ...summary, evidence }) + '\n' })
  return { entries, prior, today, summary }
}
