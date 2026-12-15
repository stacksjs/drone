import { id, int, record } from './patrol-input'

export function herdSheet(input: unknown) {
  const row = record(input, 'profile source viewSha256 photoSha256 width height')
  const { profile, source, viewSha256, photoSha256 } = row
  if (profile !== 'blind-herd-v1' || !['synthetic', 'benchmark', 'field'].includes(String(source)) || typeof source !== 'string'
    || typeof viewSha256 !== 'string' || typeof photoSha256 !== 'string'
    || !/^[a-f0-9]{64}$/.test(viewSha256) || !/^[a-f0-9]{64}$/.test(photoSha256)) throw new Error('Invalid worksheet')
  const width = int(row.width, 2, 16384), height = int(row.height, 2, 16384)
  if (width * height > 16000000) throw new Error('Oversize photo')
  return { profile, source, viewSha256, photoSha256, width, height }
}

export type HerdSheet = ReturnType<typeof herdSheet>
export interface HerdMark { x: number, y: number }

export function herdMarks(sheet: HerdSheet, input: unknown) {
  const row = record(input, 'profile viewSha256 photoSha256 observerId independent fullBlock followUpSeconds marks')
  if (row.profile !== 'herd-marks-v1' || row.viewSha256 !== sheet.viewSha256 || row.photoSha256 !== sheet.photoSha256
    || row.independent !== true || typeof row.fullBlock !== 'boolean')
    throw new Error('Invalid count')
  const marks = validatePixels(sheet, row.marks)
  return { profile: row.profile, viewSha256: row.viewSha256, photoSha256: row.photoSha256, observerId: id(row.observerId),
    independent: true, fullBlock: row.fullBlock, followUpSeconds: int(row.followUpSeconds, 0, 86400), marks }
}

export interface HerdPhoto { photoSha256: string, width: number, height: number }
function validatePixels(sheet: HerdPhoto, value: unknown) {
  if (!Array.isArray(value) || value.length > 2000) throw new Error('Invalid marks')
  const seen = new Set<number>()
  return value.map(item => {
    const mark = record(item, 'x y')
    const x = int(mark.x, 0, sheet.width - 1), y = int(mark.y, 0, sheet.height - 1)
    const key = y * sheet.width + x
    if (seen.has(key)) throw new Error('Duplicate mark')
    seen.add(key)
    return { x, y }
  })
}

// A photo alone carries no registration, time, independence or block coverage.
export function photoMarks(photo: HerdPhoto, input: unknown) {
  const row = record(input, 'profile photoSha256 width height observerId followUpSeconds visibility marks')
  if (row.profile !== 'herd-photo-pixels-v1' || row.photoSha256 !== photo.photoSha256
    || row.width !== photo.width || row.height !== photo.height || !/^[a-f0-9]{64}$/.test(photo.photoSha256)
    || (row.visibility !== 'partial' && row.visibility !== 'whole-photo')) throw new Error('Invalid photo count')
  const width = int(row.width, 2, 16384), height = int(row.height, 2, 16384)
  if (width * height > 32000000) throw new Error('Oversize photo')
  return { profile: row.profile, photoSha256: photo.photoSha256, width, height, observerId: id(row.observerId),
    followUpSeconds: int(row.followUpSeconds, 0, 86400), visibility: row.visibility, marks: validatePixels(photo, row.marks) }
}
