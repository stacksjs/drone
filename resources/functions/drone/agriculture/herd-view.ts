import { dirname, join } from 'node:path'
import { checkOpaquePng, readBytes } from '../mapping/photo'
import { readMissionFile } from '../missions/files'
import { parseJsonSafe, utf8ByteLengthWithin } from '../shared/browser-files'
import { analyzeHerd, herdByteLimit, herdDigest } from './herd'
import { herdMarks, herdSheet } from './herd-marks'
import { int, record } from './patrol-input'

function invalid(): never { throw new Error('Invalid registered herd view') }

/** One externally registered, north-up image covering the exact outer edges of the block. */
export async function prepareHerdView(report: ReturnType<typeof analyzeHerd>['report'], path: string, marked?: string) {
  const text = await readMissionFile(path, { maxBytes: 16384, preserveBom: true })
  const view = record(parseJsonSafe(text, invalid), 'profile blockSha256 visitSha256 photoSha256 observedAtMs clockBoundMs positionBoundMm toleranceMm')
  if (view.profile !== 'north-up-block-v1' || view.blockSha256 !== report.blockSha256 || view.visitSha256 !== report.visitSha256) invalid()
  const observedAtMs = int(view.observedAtMs, report.validFromMs, report.asOfMs)
  const clockBoundMs = int(view.clockBoundMs, 0, report.maxSkewMs)
  const positionBoundMm = int(view.positionBoundMm, 0, 10000)
  const toleranceMm = int(view.toleranceMm, 1, 10000)
  if (observedAtMs - clockBoundMs < Math.max(report.validFromMs, report.asOfMs - report.maxAgeMs)
    || observedAtMs + clockBoundMs > Math.min(report.asOfMs, report.validUntilMs)) invalid()
  const photo = await readBytes(join(dirname(path), 'view.png'), 16 * 1024 * 1024, 57)
  if (herdDigest(photo) !== view.photoSha256) invalid()
  const { width, height } = checkOpaquePng(photo)
  if (report.width * height !== report.height * width) invalid()
  const pitch = report.width * report.cellMm / width
  if (pitch < 1 || positionBoundMm < Math.ceil(Math.SQRT1_2 * pitch + Math.SQRT2)) invalid()
  const sheet = herdSheet({ profile: 'blind-herd-v1', source: report.source, photoSha256: view.photoSha256,
    viewSha256: herdDigest(text), width, height })
  const entries = [
    { path: 'view.json', contents: text },
    { path: 'blind/view.png', contents: photo },
    { path: 'blind/herd-sheet.json', contents: JSON.stringify(sheet) + '\n' },
  ]
  if (marked === undefined) return { entries, reference: undefined, overlay: undefined }
  if (typeof marked !== 'string' || !utf8ByteLengthWithin(marked, herdByteLimit)) invalid()
  const result = herdMarks(sheet, parseJsonSafe(marked, invalid))
  const points = result.marks.map(({ x, y }, i) => ({
    pointId: 'mark-' + (i + 1), eastMm: report.westMm + Math.floor((x + 0.5) * pitch),
    northMm: report.northMm - Math.floor((y + 0.5) * pitch),
  }))
  const reference = JSON.stringify({ profile: 'herd-reference-v1', blockSha256: report.blockSha256,
    visitSha256: report.visitSha256, observerId: result.observerId, independent: true, fullBlock: result.fullBlock,
    observedAtMs, clockBoundMs, positionBoundMm, toleranceMm, followUpSeconds: result.followUpSeconds, headCount: points.length, points }) + '\n'
  return { entries: [...entries, { path: 'marks.json', contents: marked }], reference, overlay: { photo, width, height, marks: result.marks } }
}
