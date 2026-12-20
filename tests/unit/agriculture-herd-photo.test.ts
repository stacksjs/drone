import { pairDetails, photoWindow } from '../../resources/functions/drone/agriculture/herd-photo-review-client'
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { markHerdPoint, nearbyHerdMarks, openHerdJpeg } from '../../resources/functions/drone/agriculture/herd-client'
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

test('pasture JPEGs accept exactly 16 MiB and report larger originals before reading them', async () => {
  const bytes = Buffer.alloc(16777217)
  jpeg.copy(bytes)
  expect(jpegFrame(bytes.subarray(0, 16777216))).toEqual({ width: 640, height: 480 })
  const message = 'This JPEG is 16,777,217 bytes. The limit is 16,777,216 bytes (16 MiB). Leave this photo unassessed.'
  expect(() => jpegFrame(bytes)).toThrow(message)
  const file = new File([bytes], 'pasture.jpg')
  file.arrayBuffer = async () => { throw new Error('Unexpected read') }
  await expect(openHerdJpeg([file])).rejects.toThrow(message)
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

function tap(clientX: number, clientY: number) {
  const target = { getBoundingClientRect: () => ({ left: -100, top: 10, width: 320, height: 240 }) }
  return { target, clientX, clientY } as unknown as MouseEvent
}

test('herd corrections find every near mark in screen space and keep the source order on a move', () => {
  const points = [{ x: 200, y: 40 }, { x: 202, y: 40 }, { x: 246, y: 40 }, { x: 247, y: 40 }]
  expect(nearbyHerdMarks(photo, points, tap(1.25, 30.25))).toEqual([1, 0, 2])
  expect(nearbyHerdMarks(photo, points, tap(0.75, 30.25))).toEqual([0, 1])
  expect(nearbyHerdMarks(photo, points, tap(190, 30))).toEqual([])
  const updated = markHerdPoint(photo, points, tap(100, 120), 1)
  expect(updated).toEqual([points[0]!, { x: 400, y: 220 }, ...points.slice(2)])
  expect(points[1]).toEqual({ x: 202, y: 40 })
  for (const index of [-1, 4, 1.5]) expect(() => markHerdPoint(photo, points, tap(100, 120), index)).toThrow()
  expect(() => markHerdPoint(photo, points, tap(0, 30), 1)).toThrow()
  expect(() => markHerdPoint(photo, points, tap(220, 30), 1)).toThrow()
})

test('a full photo permits replacement but never a 2001st mark', () => {
  const points = Array.from({ length: 2000 }, (_, i) => ({ x: i % 640, y: Math.floor(i / 640) }))
  expect(markHerdPoint(photo, points, tap(219.75, 249.75), 0)[0]).toEqual({ x: 639, y: 479 })
  expect(() => markHerdPoint(photo, points, tap(219.75, 249.75))).toThrow()
})

test('review exposes an isolated wrong neighbour by original mark numbers without changing the report', () => {
  const a = { ...saved, marks: [{ x: 10, y: 10 }, { x: 71, y: 14 }] }
  const b = { ...saved, observerId: 'other', marks: [{ x: 74, y: 10 }, { x: 135, y: 14 }] }
  const report = comparePhotoCounts(photo, a, b, 5)
  const original = JSON.stringify(report)
  const pairs = pairDetails(report)
  expect(pairs).toHaveLength(1)
  expect(pairs[0]).toMatchObject({ first: 2, second: 1, distance: 5, x: 71, y: 14, peer: { x: 74, y: 10 } })
  expect(JSON.stringify(report)).toBe(original)
  expect(pairDetails(comparePhotoCounts(photo, a, b, 4))).toEqual([])
  expect(pairDetails(comparePhotoCounts(photo, a, b, 64))).toEqual([])
})

test('pair zoom retains both endpoints on a wide photo even with no unresolved marks', () => {
  const a = { ...saved, marks: [{ x: 0, y: 0 }] }
  const b = { ...saved, observerId: 'other', marks: [{ x: 639, y: 0 }] }
  const report = comparePhotoCounts(photo, a, b, 639)
  expect(report.unresolvedMarks).toBe(0)
  expect(photoWindow(report, pairDetails(report)[0])).toBe('0 0 640 480')
  expect(photoWindow(report, undefined)).toBe('0 0 640 480')
})
