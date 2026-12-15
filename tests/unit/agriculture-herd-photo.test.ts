import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { jpegFrame } from '../../resources/functions/drone/agriculture/herd-jpeg'
import { herdMarks, herdSheet, photoMarks } from '../../resources/functions/drone/agriculture/herd-marks'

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
