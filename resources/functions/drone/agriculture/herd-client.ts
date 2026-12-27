import { createObjectUrl, parseJsonSafe, readBoundedBytes, readBoundedUtf8File, releaseObjectUrl } from '../shared/browser-files'
import { sha256HexWeb } from '../shared/digest-web'
import { photoPixel, resolveEventImage } from './photo-pixel'
import { checkHerdJpegSize, jpegFrame } from './herd-jpeg'
import type { HerdMark, HerdPhoto, HerdSheet } from './herd-marks'
import { herdMarks, herdSheet, photoMarks } from './herd-marks'

export async function digestPhoto(bytes: ArrayBuffer) {
  return sha256HexWeb(bytes)
}

export async function openHerdJpeg(files: File[]) {
  const photo = files.find(f => /\.jpe?g$/i.test(f.name))
  const saved = files.find(f => f !== photo)
  if (!photo || files.length > 2 || (saved && (!/\.json$/i.test(saved.name) || saved.size > 131072)))
    throw new Error('Invalid photo selection')
  checkHerdJpegSize(photo.size)
  const bytes = await readBoundedBytes(photo, 16 * 1024 * 1024, () => { throw new Error('Invalid photo selection') })
  const raw = jpegFrame(new Uint8Array(bytes))
  const blob = new Blob([bytes], { type: 'image/jpeg' })
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' })
  let width: number, height: number
  try {
    ({ width, height } = bitmap)
  }
  finally { bitmap.close() }
  if (width !== raw.width || height !== raw.height)
    throw new Error('Unexpected decoded dimensions')
  const sheet = { width, height, photoSha256: await digestPhoto(bytes) }
  const invalidPhoto = (): never => { throw new Error('Invalid photo selection') }
  const marks = saved ? photoMarks(sheet, parseJsonSafe(await readBoundedUtf8File(saved, 131072, invalidPhoto), invalidPhoto)).marks : []
  return { sheet, marks, image: createObjectUrl(blob) }
}

export async function openHerdView(files: File[]) {
  const sheetFile = files.find(f => f.name === 'herd-sheet.json')
  const photo = files.find(f => f.name === 'view.png')
  const saved = files.find(f => f !== sheetFile && f !== photo)
  const invalidSelection = (): never => { throw new Error('Invalid selection') }
  if (!sheetFile || !photo || files.length > 3 || sheetFile.size > 4096 || photo.size > 16777216 || (saved && saved.size > 131072))
    throw new Error('Invalid selection')
  const sheet = herdSheet(parseJsonSafe(await readBoundedUtf8File(sheetFile, 4096, invalidSelection), invalidSelection))
  const marks = saved ? herdMarks(sheet, parseJsonSafe(await readBoundedUtf8File(saved, 131072, invalidSelection), invalidSelection)).marks : []
  const bytes = await readBoundedBytes(photo, 16777216, () => { throw new Error('Wrong view') })
  if (bytes.byteLength < 24) throw new Error('Wrong view')
  const header = new DataView(bytes)
  if (await digestPhoto(bytes) !== sheet.photoSha256
    || header.getUint32(0) !== 0x89504E47 || header.getUint32(4) !== 0x0D0A1A0A
    || header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452
    || header.getUint32(16) !== sheet.width || header.getUint32(20) !== sheet.height)
    throw new Error('Wrong view')
  const blob = new Blob([bytes], { type: 'image/png' })
  const bitmap = await createImageBitmap(blob)
  try {
    if (bitmap.width !== sheet.width || bitmap.height !== sheet.height)
      throw new Error('Wrong view')
  }
  finally { bitmap.close() }
  return { sheet, marks, image: createObjectUrl(blob) }
}

// Use the displayed pixel centres, including any pan and zoom. A nearby
// mark is only a candidate. The observer must choose the correction.
export function nearbyHerdMarks(sheet: HerdPhoto, marks: HerdMark[], event: MouseEvent) {
  const fallbackTarget = event.target as Element | null
  const fallbackCurrent = event.currentTarget as Element | null
  const target = resolveEventImage(event)
    ?? (typeof fallbackTarget?.getBoundingClientRect === 'function' ? fallbackTarget : null)
    ?? (typeof fallbackCurrent?.getBoundingClientRect === 'function' ? fallbackCurrent : null)
  if (!target || typeof target.getBoundingClientRect !== 'function') return []
  const rect = target.getBoundingClientRect()
  const x = event.clientX - rect.left, y = event.clientY - rect.top
  if (!(x >= 0 && x < rect.width && y >= 0 && y < rect.height)) return []
  return marks.map((mark, index) => ({
    index, distance: Math.hypot((mark.x + 0.5) * rect.width / sheet.width - x, (mark.y + 0.5) * rect.height / sheet.height - y),
  })).filter(item => item.distance <= 22).sort((a, b) => a.distance - b.distance).map(item => item.index)
}

export function markHerdPoint(sheet: HerdPhoto, marks: HerdMark[], event: MouseEvent, replace?: number) {
  const point = photoPixel(sheet, event)
  if (!point || marks.some((mark, i) => i !== replace && mark.x === point.x && mark.y === point.y)) throw new Error('Invalid mark')
  const { x, y } = point
  if (replace !== undefined) {
    if (!Number.isInteger(replace) || replace < 0 || replace >= marks.length) throw new Error('Missing mark')
    return marks.map((mark, i) => i === replace ? { x, y } : mark)
  }
  if (marks.length >= 2000) throw new Error('Too many marks')
  return [...marks, { x, y }]
}

export function herdDownload(sheet: HerdSheet | HerdPhoto, marks: HerdMark[], form: HTMLFormElement) {
  const data = new FormData(form)
  const seconds = data.get('seconds')
  if (typeof seconds !== 'string' || !/^\d{1,5}$/.test(seconds) || !['full', 'partial'].includes(String(data.get('visibility'))))
    throw new Error('Invalid review')
  const result = !('viewSha256' in sheet)
    ? photoMarks(sheet, { ...sheet, profile: 'herd-photo-pixels-v1', observerId: data.get('observer'),
      followUpSeconds: Number(seconds), visibility: data.get('visibility') === 'full' ? 'whole-photo' : 'partial', marks })
    : herdMarks(sheet, { profile: 'herd-marks-v1', photoSha256: sheet.photoSha256, viewSha256: sheet.viewSha256,
    observerId: data.get('observer'), followUpSeconds: Number(seconds), independent: data.get('independent') === 'yes',
    fullBlock: data.get('visibility') === 'full', marks })
  return createObjectUrl(new Blob([JSON.stringify(result) + '\n'], { type: 'application/json' }))
}

export function releaseHerdFile(url: string) {
  releaseObjectUrl(url)
}
