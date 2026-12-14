import { constants } from 'node:fs'
import { lstat, open, opendir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { crc32, inflateSync } from 'node:zlib'
import { createImageData, decode, encode } from 'ts-images'
import type { CompletedArtifactEntry } from '../../artifacts/completed-directory'
import { completedArtifactLimits, writeCompletedArtifact } from '../../artifacts/completed-directory'
import { id, int, record } from '../agriculture/patrol-input'
import { pestHash, pestLimit, pestRoute } from '../agriculture/pests'
import { readMissionFile } from '../missions/files'
import { registeredGeoTiff } from './geotiff'
import { registerPlane } from './registration'

function invalid(): never { throw new TypeError('Invalid registered RGB campaign') }
const MiB = 1024 * 1024

async function readBytes(path: string, maximum: number, minimum: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > maximum || stat.size < minimum) invalid()
    const bytes = Buffer.alloc(stat.size + 1)
    let used = 0
    while (used < bytes.length) {
      const { bytesRead } = await file.read(bytes, used, bytes.length - used, null)
      if (!bytesRead) break
      used += bytesRead
    }
    if (used !== stat.size) invalid()
    return bytes.subarray(0, used)
  }
  finally { await file.close() }
}

// Bound the raster before invoking the image codec. Accept only unambiguous
// non-interlaced 8-bit RGB/RGBA with no orientation or colour transform.
function checkPng(bytes: Buffer) {
  if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || bytes.readUInt32BE(8) !== 13
    || bytes.toString('hex', 12, 16) !== '49484452' || bytes[24] !== 8 || ![2, 6].includes(bytes[25]!)
    || bytes[26] || bytes[27] || bytes[28]) invalid()
  const width = int(bytes.readUInt32BE(16), 2, 16384), height = int(bytes.readUInt32BE(20), 2, 16384)
  if (width * height > 16000000) invalid()
  const chunks: Buffer[] = []
  let offset = 33
  if (crc32(bytes.subarray(12, 29)) !== bytes.readUInt32BE(29)) invalid()
  while (offset < bytes.length) {
    const size = bytes.readUInt32BE(offset), end = offset + 8 + size
    if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) invalid()
    const type = bytes.toString('hex', offset + 4, offset + 8)
    if (type === '49454e44') {
      if (size || end + 4 !== bytes.length || !chunks.length) invalid()
      const stride = 1 + width * (bytes[25] === 2 ? 3 : 4)
      const scanlines = inflateSync(Buffer.concat(chunks), { maxOutputLength: stride * height })
      if (scanlines.length !== stride * height) invalid()
      for (let i = 0; i < scanlines.length; i += stride) if (scanlines[i]! > 4) invalid()
      return { width, height }
    }
    if (type !== '49444154' || chunks.length >= 4096) invalid()
    chunks.push(bytes.subarray(offset + 8, end))
    offset = end + 4
  }
  return invalid()
}

type Plan = ReturnType<typeof pestRoute>
function grid(plan: Plan) {
  const width = plan.width * plan.samplesPerSide, height = plan.height * plan.samplesPerSide
  const pitch = plan.cellMm / plan.samplesPerSide
  const world = [pitch / 1000, 0, 0, -pitch / 1000, (plan.westMm + pitch / 2) / 1000, (plan.northMm - pitch / 2) / 1000].join('\n') + '\n'
  return { width, height, pitch, world }
}

interface FrameEvidence {
  captureId: string
  triggerId: string
  capturedAtMs: number
  imageSha256: string
  width: number
  height: number
  maxControl: number
  residuals: { id: string, errorMm: number, boundMm: number }[]
}

async function renderCampaign(routePath: string, campaignPath: string) {
  const routeText = await readMissionFile(routePath, { maxBytes: 32768, preserveBom: true })
  const plan = pestRoute(routeText), { width, height, pitch, world } = grid(plan)
  const text = await readMissionFile(campaignPath, { maxBytes: 2 * MiB, preserveBom: true })
  const input = record(JSON.parse(text), 'profile routeSha256 geometry independence calibrationId toleranceMm maxVisitSpanMs visits')
  if (input.profile !== 'plane-registration-v1' || input.routeSha256 !== plan.routeSha256 || input.geometry !== 'declared-flat-undistorted'
    || input.independence !== 'declared-held-out' || !Array.isArray(input.visits) || !input.visits.length || input.visits.length > 64
    || input.visits.length * width * height > 2500000 || input.visits.length * plan.width * plan.height > 65536) invalid()
  const calibrationId = id(input.calibrationId), toleranceMm = int(input.toleranceMm, 1, 1000000)
  if (toleranceMm * 4 >= plan.cellMm) invalid()
  const maxSpan = int(input.maxVisitSpanMs, 0, 86400000)
  const seenVisits = new Set<string>(), frames = new Set<string>(), triggers = new Set<string>()
  const entries: CompletedArtifactEntry[] = [{ path: 'route.json', contents: routeText }, { path: 'images/campaign.json', contents: text }]
  const visits = [], results = []
  const roles = new Map<string, string>(), locations = new Map<string, string>()
  let remaining = 64 * MiB, previousTime = -1, previousSequence = -1, work = 0, decoded = 0
  for (const item of input.visits) {
    const v = record(item, 'sequence visitId triggers images')
    const visitId = id(v.visitId), sequence = int(v.sequence, 0, 1000000)
    if (seenVisits.has(visitId) || sequence <= previousSequence || (!seenVisits.size && sequence !== 0)
      || !Array.isArray(v.triggers) || !Array.isArray(v.images) || !v.images.length || v.images.length > 64 || v.images.length !== v.triggers.length) invalid()
    seenVisits.add(visitId)
    previousSequence = sequence
    const log = new Map<string, { captureId: string, capturedAtMs: number, sha256: string }>()
    for (const event of v.triggers) {
      const t = record(event, 'triggerId captureId capturedAtMs imageSha256')
      const triggerId = id(t.triggerId), captureId = id(t.captureId)
      const capturedAtMs = int(t.capturedAtMs, 0, 8640000000000000)
      if (triggers.has(triggerId) || frames.has(captureId) || capturedAtMs <= previousTime || typeof t.imageSha256 !== 'string') invalid()
      triggers.add(triggerId)
      frames.add(captureId)
      log.set(triggerId, { captureId, capturedAtMs, sha256: t.imageSha256 })
    }
    const times = [...log.values()].map(t => t.capturedAtMs), capturedAtMs = Math.max(...times)
    if (capturedAtMs - Math.min(...times) > maxSpan || frames.size > 256) invalid()
    previousTime = capturedAtMs
    const evidence: FrameEvidence[] = []
    const pixels = Buffer.alloc(width * height * 4), sources = Buffer.alloc(width * height), counts = Buffer.alloc(width * height)
    const margin = new Float64Array(width * height).fill(-1)
    for (const item of v.images) {
      const image = record(item, 'captureId triggerId capturedAtMs registration')
      const captureId = id(image.captureId), triggerId = id(image.triggerId)
      const trigger = log.get(triggerId) ?? invalid()
      if (trigger.captureId !== captureId || trigger.capturedAtMs !== image.capturedAtMs) invalid()
      log.delete(triggerId)
      const filename = captureId + '.png'
      const bytes = await readBytes(join(dirname(campaignPath), filename), Math.min(remaining, 32 * MiB), 57)
      remaining -= bytes.length
      if (pestHash(bytes) !== trigger.sha256) invalid()
      const size = checkPng(bytes)
      work += width * height
      decoded += size.width * size.height
      if (work > 32000000 || decoded > 64000000) invalid()
      const { sample, residuals, maxControl, control, checks } = registerPlane(image.registration, size.width, size.height, toleranceMm)
      // A held-out point may recur on multiple photos, never as a fit point.
      for (const [role, points] of [['control', control], ['check', checks]] as const) {
        for (const point of points) {
          const position = point.position.join()
          if (locations.has(point.key) && locations.get(point.key) !== position) invalid()
          if (roles.has(position) && roles.get(position) !== role) invalid()
          roles.set(position, role)
          locations.set(point.key, position)
        }
      }
      const raster = await decode(bytes)
      if (raster.width !== size.width || raster.height !== size.height || raster.bitDepth !== 8) invalid()
      const channels = raster.data.length / (size.width * size.height)
      if (channels !== 3 && channels !== 4) invalid()
      entries.push({ path: 'images/' + filename, contents: bytes })
      evidence.push({ captureId, triggerId, capturedAtMs: trigger.capturedAtMs, imageSha256: trigger.sha256, ...size, residuals, maxControl })
      for (let i = 0; i < sources.length; i++) {
        const east = plan.westMm + (i % width + 0.5) * pitch, north = plan.northMm - (Math.floor(i / width) + 0.5) * pitch
        const point = sample(east, north)
        if (!point) continue
        const index = channels * (point.y * size.width + point.x)
        if (channels === 4 && raster.data[index + 3] !== 255) continue
        counts[i] = counts[i]! + 1
        // Prefer the most interior supported view. The declared image order breaks ties.
        if (point.margin <= margin[i]!) continue
        margin[i] = point.margin
        sources[i] = evidence.length
        for (let k = 0; k < 3; k++) pixels[4 * i + k] = raster.data[index + k]!
        pixels[4 * i + 3] = 1
      }
    }
    const unknown = sources.filter(n => !n).length, overlap = counts.filter(n => n > 1).length
    if (unknown === sources.length || log.size) invalid()
    const preview = createImageData(width, height, { hasAlpha: true, bitDepth: 8 })
    preview.data.set(pixels)
    for (let i = 0; i < sources.length; i++) preview.data[i * 4 + 3] = sources[i] ? 255 : 0
    entries.push({ path: visitId + '.tif', contents: registeredGeoTiff(plan, preview.data) })
    const png = await encode(preview, 'png')
    entries.push({ path: visitId + '.png', contents: png }, { path: visitId + '.pgw', contents: world }, { path: visitId + '.sources', contents: sources })
    const registrationId = 'r-' + pestHash(JSON.stringify([plan.routeSha256, calibrationId, toleranceMm, item, pestHash(sources)])).slice(0, 62)
    const captureId = 'map-' + visitId.slice(0, 48) + '-' + sequence
    const sha256 = pestHash(JSON.stringify([plan.routeSha256, sequence, visitId, captureId, capturedAtMs, calibrationId, registrationId, toleranceMm, pestHash(pixels)]))
    visits.push({ sequence, visitId, captureId, capturedAtMs, calibrationId, registrationId, errorMm: toleranceMm, sha256, data: pixels.toString('base64') })
    results.push({ visitId, registrationId, evidence, unknown, overlap })
  }
  const history = JSON.stringify({ routeSha256: plan.routeSha256, visits }) + '\n'
  if (Buffer.byteLength(history) > pestLimit) invalid()
  entries.push({ path: 'history.json', contents: history })
  const files = entries.map(e => ({ path: e.path, bytes: typeof e.contents === 'string' ? Buffer.byteLength(e.contents) : e.contents.length, sha256: pestHash(e.contents) }))
  const summary = {
    profile: input.profile, source: plan.source, crs: plan.crs, width, height, pitchMm: pitch, images: frames.size, visits: results.length,
    unknownPixels: results.reduce((sum, r) => sum + r.unknown, 0), physicalAccuracyVerified: false, terrainReconstructed: false,
  }
  const manifest = JSON.stringify({ ...summary, results, files }) + '\n'
  return { entries, manifest, summary, routeText, history, files }
}

export async function registerRgbCampaign(routePath: string, campaignPath: string, destination: string) {
  const { entries, manifest, summary } = await renderCampaign(routePath, campaignPath)
  await writeCompletedArtifact(destination, entries, manifest)
  return { ...summary, manifestSha256: pestHash(manifest) }
}

// Work on a private, stationary copy. Generate paths from the validated
// campaign, never from the supplied manifest. Reject extra GIS sidecars.
export async function verifyRgbCampaign(directory: string, digest: string) {
  if (!directory || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) invalid()
  const root = resolve(directory), images = join(root, 'images')
  if (!(await lstat(root)).isDirectory() || !(await lstat(images)).isDirectory()) invalid()
  const saved = await readBytes(join(root, 'manifest.json'), completedArtifactLimits.manifestBytes, 1)
  if (pestHash(saved) !== digest) invalid()
  const { manifest, files, summary, routeText, history } = await renderCampaign(join(root, 'route.json'), join(images, 'campaign.json'))
  if (!saved.equals(Buffer.from(manifest))) invalid()
  const expected = new Set(['manifest.json', 'images', ...files.map(file => file.path)])
  for (const prefix of ['', 'images/']) {
    for await (const entry of await opendir(join(root, prefix))) {
      const path = prefix + entry.name
      if (!expected.delete(path) || !(path === 'images' ? entry.isDirectory() : entry.isFile())) invalid()
    }
  }
  if (expected.size) invalid()
  for (const file of files) {
    const bytes = await readBytes(join(root, file.path), file.bytes, file.bytes)
    if (pestHash(bytes) !== file.sha256) invalid()
  }
  const receipt = { ...summary, manifestSha256: digest, verifiedFiles: files.length, producerAuthenticated: false }
  return { receipt, routeText, history }
}
