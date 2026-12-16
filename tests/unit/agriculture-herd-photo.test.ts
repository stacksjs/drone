import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { jpegFrame } from '../../resources/functions/drone/agriculture/herd-jpeg'
import { herdMarks, herdSheet, photoMarks } from '../../resources/functions/drone/agriculture/herd-marks'
import { comparePhotoCounts } from '../../resources/functions/drone/agriculture/herd-photo-comparison'

const jpeg = readFileSync('tests/fixtures/camera/green.jpg')
const photo = { width: 640, height: 480, photoSha256: 'a'.repeat(64) }
const saved = { ...photo, profile: 'herd-photo-pixels-v1', observerId: 'observer-b', followUpSeconds: 60, visibility: 'partial', marks: [{ x: 639, y: 479 }] }

test('JPEG dimensions ignore EXIF thumbnails and retain a bounded primary image', () => {
  const app = Buffer.from([255, 225, 0, 6, 255, 216, 255, 217])
  const withThumbnail = Buffer.concat([jpeg.subarray(0, 2), app, jpeg.subarray(2)])
  expect(jpegFrame(withThumbnail)).toEqual({ width: 640, height: 480 })
  expect(jpegFrame(Buffer.concat([jpeg, Buffer.alloc(16)]))).toEqual(jpegFrame(jpeg))
  const oversized = Buffer.from(jpeg)
  const sof = oversized.indexOf(Buffer.from([255, 192]))
  expect(sof).toBeGreaterThan(0)
  oversized.writeUInt16BE(6000, sof + 5)
  oversized.writeUInt16BE(6000, sof + 7)
  const repeated = Buffer.concat([jpeg.subarray(0, sof), jpeg.subarray(sof, sof + 2 + jpeg.readUInt16BE(sof + 2)), jpeg.subarray(sof)])
  for (const bad of [oversized, repeated, withThumbnail.subarray(0, -2), Buffer.from([255, 216, 255, 225, 255, 255]), Buffer.alloc(0)])
    expect(() => jpegFrame(bad)).toThrow()
})

test('single-photo marks stay in displayed pixels and cannot claim block coverage or independence', () => {
  expect(photoMarks(photo, saved)).toEqual(saved)
  expect(photoMarks(photo, { ...saved, visibility: 'whole-photo', marks: [] }).marks).toEqual([])
  for (const change of [{ profile: 'herd-marks-v1' }, { photoSha256: 'b'.repeat(64) }, { width: 639 }, { height: 481 },
    { visibility: 'full' }, { fullBlock: true }, { independent: true }, { marks: [{ x: 640, y: 0 }] },
    { marks: [{ x: 0, y: 480 }] }, { marks: [...saved.marks, ...saved.marks] }, { marks: Array(2001).fill(saved.marks[0]) }])
    expect(() => photoMarks(photo, { ...saved, ...change })).toThrow()
  const registered = herdSheet({ ...photo, profile: 'blind-herd-v1', source: 'field', viewSha256: 'b'.repeat(64) })
  expect(() => herdMarks(registered, saved)).toThrow()
})

test('equal totals can hide disagreement and only isolated pairs count at the inclusive radius', () => {
  const a = { ...saved, marks: [...saved.marks, { x: 10, y: 10 }] }
  const b = { ...saved, observerId: 'other', visibility: 'whole-photo', marks: [{ x: 13, y: 14 }, { x: 400, y: 15 }] }
  const report = comparePhotoCounts(photo, a, b, 5)
  expect(report).toMatchObject({ paired: 1, unresolvedMarks: 2, partial: true, independenceAuthenticated: false, physicalCountVerified: false })
  expect(report.observerA.marks.map(m => m.pairedIndex)).toEqual([null, 0])
  expect(report.observerB.marks.map(m => m.pairedIndex)).toEqual([1, null])
  expect(comparePhotoCounts(photo, b, a, 5).observerB).toEqual(report.observerA)
  expect(comparePhotoCounts(photo, a, b, 4).paired).toBe(0)
  expect(comparePhotoCounts(photo, { ...a, marks: [] }, { ...b, marks: [] }, 0).physicalCountVerified).toBeFalse()
  for (const invalid of [a, { ...b, width: 639 }, { ...b, photoSha256: 'b'.repeat(64) }])
    expect(() => comparePhotoCounts(photo, a, invalid, 5)).toThrow()
  for (const invalid of [-1, NaN, 1.5, 641]) expect(() => comparePhotoCounts(photo, a, b, invalid)).toThrow()
})

test('crowded neighbours stay unresolved on both sides even at the ends of a chain', () => {
  const row = (observerId: string, ...xs: number[]) => ({ ...saved, observerId, marks: xs.map(x => ({ x, y: 0 })) })
  const a = row('first', 0, 2)
  for (const b of [row('second', 1), row('second', 1, 3)]) {
    const report = comparePhotoCounts(photo, a, b, 1)
    expect(report.observerA.ambiguous).toBe(2)
    expect(report.observerB.ambiguous).toBe(b.marks.length)
    expect(report.paired).toBe(0)
  }
  const marks = Array.from({ length: 2000 }, (_, i) => ({ x: i % 50, y: Math.floor(i / 50) }))
  expect(comparePhotoCounts(photo, { ...a, marks }, { ...saved, marks }, 100).unresolvedMarks).toBe(4000)
})
