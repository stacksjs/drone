import { dirname, join } from 'node:path'
import { decode } from 'ts-images'
import { checkPng, readBytes } from '../mapping/photo'
import { readMissionFile } from '../missions/files'
import { analyzeHerd, herdDigest } from './herd'
import { herdMarks, herdSheet } from './herd-marks'
import { int, record } from './patrol-input'

function invalid(): never { throw new Error('Invalid registered herd view') }

/** One externally registered, north-up image covering the exact outer edges of the block. */
export async function prepareHerdView(report: ReturnType<typeof analyzeHerd>['report'], path: string, marked?: string) {
  const text = await readMissionFile(path, { maxBytes: 16384, preserveBom: true })
  const view = record(JSON.parse(text), 'profile blockSha256 visitSha256 photoSha256 observedAtMs clockBoundMs positionBoundMm toleranceMm')
  if (view.profile !== 'north-up-block-v1' || view.blockSha256 !== report.blockSha256 || view.visitSha256 !== report.visitSha256) invalid()
  const observedAtMs = int(view.observedAtMs, report.validFromMs, report.asOfMs)
  const clockBoundMs = int(view.clockBoundMs, 0, report.maxSkewMs)
  const positionBoundMm = int(view.positionBoundMm, 0, 10000)
  const toleranceMm = int(view.toleranceMm, 1, 10000)
  if (observedAtMs - clockBoundMs < Math.max(report.validFromMs, report.asOfMs - report.maxAgeMs)
    || observedAtMs + clockBoundMs > Math.min(report.asOfMs, report.validUntilMs)) invalid()
  const photo = await readBytes(join(dirname(path), 'view.png'), 16 * 1024 * 1024, 57)
  if (herdDigest(photo) !== view.photoSha256) invalid()
  const { width, height } = checkPng(photo)
  if (report.width * height !== report.height * width) invalid()
  const pitch = report.width * report.cellMm / width
  if (pitch < 1 || positionBoundMm < Math.ceil(Math.SQRT1_2 * pitch + Math.SQRT2)) invalid()
  const decoded = await decode(photo)
  if (decoded.width !== width || decoded.height !== height || decoded.data.length !== width * height * 4
    || decoded.data.some((v, i) => i % 4 === 3 && v !== 255)) invalid()
  const sheet = herdSheet({ profile: 'blind-herd-v1', source: report.source, photoSha256: view.photoSha256,
    viewSha256: herdDigest(text), width, height })
  const entries = [
    { path: 'view.json', contents: text },
    { path: 'blind/view.png', contents: photo },
    { path: 'blind/herd-sheet.json', contents: JSON.stringify(sheet) + '\n' },
  ]
  if (marked === undefined) return { entries, reference: undefined, overlay: undefined }
  const result = herdMarks(sheet, JSON.parse(marked))
  const points = result.marks.map(({ x, y }, i) => ({
    pointId: 'mark-' + (i + 1), eastMm: report.westMm + Math.floor((x + 0.5) * pitch),
    northMm: report.northMm - Math.floor((y + 0.5) * pitch),
  }))
  const reference = JSON.stringify({ profile: 'herd-reference-v1', blockSha256: report.blockSha256,
    visitSha256: report.visitSha256, observerId: result.observerId, independent: true, fullBlock: result.fullBlock,
    observedAtMs, clockBoundMs, positionBoundMm, toleranceMm, followUpSeconds: result.followUpSeconds, headCount: points.length, points }) + '\n'
  return { entries: [...entries, { path: 'marks.json', contents: marked }], reference, overlay: { photo, width, height, marks: result.marks } }
}
