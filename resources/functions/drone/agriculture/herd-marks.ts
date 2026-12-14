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
    || row.independent !== true || typeof row.fullBlock !== 'boolean' || !Array.isArray(row.marks) || row.marks.length > 2000)
    throw new Error('Invalid count')
  const seen = new Set<number>()
  const marks = row.marks.map(item => {
    const mark = record(item, 'x y')
    const x = int(mark.x, 0, sheet.width - 1), y = int(mark.y, 0, sheet.height - 1)
    const key = y * sheet.width + x
    if (seen.has(key)) throw new Error('Duplicate mark')
    seen.add(key)
    return { x, y }
  })
  return { profile: row.profile, viewSha256: row.viewSha256, photoSha256: row.photoSha256, observerId: id(row.observerId),
    independent: true, fullBlock: row.fullBlock, followUpSeconds: int(row.followUpSeconds, 0, 86400), marks }
}
