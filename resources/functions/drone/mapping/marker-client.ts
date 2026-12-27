import { createObjectUrl, parseJsonSafe, readBoundedBytes, readBoundedUtf8File, releaseObjectUrl } from '../shared/browser-files'
import { sha256HexWeb } from '../shared/digest-web'
import { capturePixel, resolveEventImage } from '../agriculture/photo-pixel'
import { fullStill } from '../payloads/types'
import { readMarkerLabels, type MarkerPoint } from './marker-labels'

export { releaseObjectUrl as releaseMarkerUrl }

export type LabelFrame = ReturnType<typeof readMarkerLabels>[number]
export type LabelPhoto = Omit<LabelFrame, 'marks'> & { url: string }
const limit = 8 * 1024 * 1024

function fail(): never {
  throw new TypeError('Invalid marker worksheet')
}
function check(ok: unknown): asserts ok {
  if (!ok) fail()
}

export async function openLabelPhoto(files: File[]) {
  const photo = files.find(f => f.name === 'image.png'), manifest = files.find(f => f.name === 'manifest.json')
  check(files.length === 2 && photo && manifest && photo.size <= 32 * 1024 * 1024 && manifest.size <= 65536)
  const bytes = await readBoundedBytes(manifest, 65536, fail)
  const rawSaved = parseJsonSafe(new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(bytes), fail)
  check(rawSaved && typeof rawSaved === 'object' && !Array.isArray(rawSaved))
  const saved = rawSaved as Record<string, unknown>
  check(saved.profile === 'brown5-nearest-v1' && saved.width === fullStill.width && saved.height === fullStill.height)
  const png = await readBoundedBytes(photo, 32 * 1024 * 1024, fail)
  check(png.byteLength >= 24)
  const header = new DataView(png)
  check(header.getUint32(0) === 0x89504e47 && header.getUint32(4) === 0x0d0a1a0a && header.getUint32(8) === 13
    && header.getUint32(12) === 0x49484452 && header.getUint32(16) === fullStill.width && header.getUint32(20) === fullStill.height)
  const imageSha256 = await sha256HexWeb(png), manifestSha256 = await sha256HexWeb(bytes)
  check(imageSha256 === saved.imageSha256)
  const url = createObjectUrl(new Blob([png], { type: 'image/png' }))
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    check(img.naturalWidth === fullStill.width && img.naturalHeight === fullStill.height)
    return { imageSha256, manifestSha256, url }
  }
  catch (error) { releaseObjectUrl(url); throw error }
}

export function markerDetail(url: string, event: MouseEvent) {
  const point = capturePixel(fullStill, url, event)
  check(point)
  const left = Math.max(0, Math.min(fullStill.width - 96, point.x - 48))
  const top = Math.max(0, Math.min(fullStill.height - 96, point.y - 48))
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 384
  const ctx = canvas.getContext('2d')
  check(ctx)
  const target = resolveEventImage(event)
  check(target instanceof HTMLImageElement)
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(target, left, top, 96, 96, 0, 0, 384, 384)
  return { left, top, url: canvas.toDataURL() }
}

export function labelPosition(crop: ReturnType<typeof markerDetail>, event: MouseEvent) {
  const point = capturePixel({ width: 384, height: 384 }, crop.url, event)
  check(point)
  const x = crop.left + Math.round(point.x / 2) / 2, y = crop.top + Math.round(point.y / 2) / 2
  return { x: Math.max(.5, Math.min(fullStill.width - .5, x)), y: Math.max(.5, Math.min(fullStill.height - .5, y)) }
}

export function frameLabels(photo: LabelPhoto, marks: MarkerPoint[] | null) {
  const frame = { manifestSha256: photo.manifestSha256, imageSha256: photo.imageSha256, marks }
  return readMarkerLabels(JSON.stringify({ profile: 'field-6-annotations-v1', frames: [frame] }))[0]!
}

export async function resumeLabels(file: File) {
  return readMarkerLabels(await readBoundedUtf8File(file, limit, fail))
}

export function labelDownload(frames: LabelFrame[]) {
  const blob = new Blob([JSON.stringify({ profile: 'field-6-annotations-v1', frames }) + '\n'], { type: 'application/json' })
  check(blob.size <= limit)
  return createObjectUrl(blob)
}

// A reviewer folder contains just the two files per photo. Read the small
// manifests first. Decode a PNG only when the observer opens that photo.
export async function labelQueue(files: File[], completed: LabelFrame[]) {
  check(files.length >= 2 && files.length <= 1280)
  const groups = new Map<string, File[]>()
  for (const file of files) {
    const parts = file.webkitRelativePath.split('/')
    check(parts.length === 3 && parts[1] && parts[2] === file.name && (file.name === 'image.png' || file.name === 'manifest.json'))
    const group = groups.get(parts[1]) ?? []
    group.push(file)
    groups.set(parts[1], group)
  }
  check(groups.size <= 640)
  const images = new Set<string>(), sources = new Set<string>()
  const known = new Map(completed.map(frame => [frame.manifestSha256, frame.imageSha256]))
  const queue = []
  for (const [name, pair] of Array.from(groups).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    const png = pair.find(f => f.name === 'image.png'), json = pair.find(f => f.name === 'manifest.json')
    check(pair.length === 2 && png && png.size && png.size <= 32 * 1024 * 1024 && json && json.size <= 65536)
    const bytes = await readBoundedBytes(json, 65536, fail), digest = await sha256HexWeb(bytes)
    const rawMeta = parseJsonSafe(new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(bytes), fail)
    check(rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta))
    const { imageSha256 } = rawMeta as Record<string, unknown>
    check(typeof imageSha256 === 'string' && /^[a-f0-9]{64}$/.test(imageSha256) && !images.has(imageSha256) && !sources.has(digest))
    images.add(imageSha256)
    sources.add(digest)
    if (known.has(digest)) {
      check(known.get(digest) === imageSha256 && await sha256HexWeb(await readBoundedBytes(png, 32 * 1024 * 1024, fail)) === imageSha256)
      known.delete(digest)
    }
    else queue.push({ name, pair, digest })
  }
  check(!known.size)
  return queue
}
