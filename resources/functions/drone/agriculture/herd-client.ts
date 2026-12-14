import type { HerdMark, HerdSheet } from './herd-marks'
import { herdMarks, herdSheet } from './herd-marks'

export async function openHerdView(files: File[]) {
  const sheetFile = files.find(f => f.name === 'herd-sheet.json')
  const photo = files.find(f => f.name === 'view.png')
  const saved = files.find(f => f !== sheetFile && f !== photo)
  if (!sheetFile || !photo || files.length > 3 || sheetFile.size > 4096 || photo.size > 16777216 || (saved && saved.size > 131072))
    throw new Error('Invalid selection')
  const sheet = herdSheet(JSON.parse(await sheetFile.text()))
  const marks = saved ? herdMarks(sheet, JSON.parse(await saved.text())).marks : []
  const bytes = await photo.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const header = new DataView(bytes)
  if (Array.from(digest, n => n.toString(16).padStart(2, '0')).join('') !== sheet.photoSha256
    || header.getUint32(0) !== 0x89504E47 || header.getUint32(4) !== 0x0D0A1A0A
    || header.getUint32(16) !== sheet.width || header.getUint32(20) !== sheet.height)
    throw new Error('Wrong view')
  const bitmap = await createImageBitmap(photo)
  bitmap.close()
  return { sheet, marks, image: URL.createObjectURL(new Blob([bytes], { type: 'image/png' })) }
}

export function markHerdPoint(sheet: HerdSheet, marks: HerdMark[], event: MouseEvent) {
  const rect = (event.target as HTMLImageElement).getBoundingClientRect()
  const x = Math.floor((event.clientX - rect.left) * sheet.width / rect.width)
  const y = Math.floor((event.clientY - rect.top) * sheet.height / rect.height)
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= sheet.width || y >= sheet.height
    || marks.length >= 2000 || marks.some(mark => mark.x === x && mark.y === y)) throw new Error('Invalid mark')
  return [...marks, { x, y }]
}

export function herdDownload(sheet: HerdSheet, marks: HerdMark[], form: HTMLFormElement) {
  const data = new FormData(form)
  const seconds = data.get('seconds')
  if (typeof seconds !== 'string' || !/^\d{1,5}$/.test(seconds) || !['full', 'partial'].includes(String(data.get('visibility'))))
    throw new Error('Invalid review')
  const result = herdMarks(sheet, { profile: 'herd-marks-v1', photoSha256: sheet.photoSha256, viewSha256: sheet.viewSha256,
    observerId: data.get('observer'), followUpSeconds: Number(seconds), independent: data.get('independent') === 'yes',
    fullBlock: data.get('visibility') === 'full', marks })
  return URL.createObjectURL(new Blob([JSON.stringify(result) + '\n'], { type: 'application/json' }))
}

export function releaseHerdFile(url: string) {
  if (url) URL.revokeObjectURL(url)
}
