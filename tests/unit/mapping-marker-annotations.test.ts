import { expect, test } from 'bun:test'
import { markerAnnotations, scoreMarkers, summarizeMarkers } from '../../resources/functions/drone/mapping/marker-annotations'

const manifestSha256 = 'a'.repeat(64), imageSha256 = 'b'.repeat(64)
const first = { code: 0, x: 12, y: 30 }, second = { code: 607, x: 100, y: 100 }
const frame = { manifestSha256, imageSha256, marks: [first, second] }
const file = (frames: unknown[]) => JSON.stringify({ profile: 'field-6-annotations-v1', frames })
const parse = (frames: unknown[]) => markerAnnotations(file(frames), [frame])
const scan = { imageSha256, status: 'review' as const, readings: [first, second] }

test('bind every annotation to a distinct capture and corrected image with disjoint reference discs', () => {
  expect(parse([frame]).frames[0]!.marks).toEqual(frame.marks)
  for (const marks of [[first, first], [first, { ...first, code: 1, x: 14 }], [{ ...first, code: 608 }],
    [{ ...first, x: 0 }], [{ ...second, y: 3040 }], [{ ...first, x: '1' }], {}, Array(133).fill(first)])
    expect(() => parse([{ ...frame, marks }])).toThrow()
  for (const frames of [[], [frame, frame], [{ ...frame, manifestSha256: imageSha256 }], [{ ...frame, notes: '' }]])
    expect(() => parse(frames)).toThrow()
  const other = { ...frame, manifestSha256: 'c'.repeat(64) }
  expect(() => markerAnnotations(file([frame, other]), [frame, other])).toThrow()
  expect(() => scoreMarkers(frame, { ...scan, imageSha256: manifestSha256 })).toThrow()
})

test('one-pixel tolerance requires unique ID and position even on a complete ID list', () => {
  const score = (readings: typeof scan.readings) => scoreMarkers(frame, { ...scan, readings })
  expect(score([{ ...first, x: 13 }, second])).toMatchObject({ matches: 2, maxErrorPx: 1 })
  expect(score([{ ...first, x: 13.01 }, second])).toMatchObject({ matches: 1, missed: [0], misplaced: [0] })
  expect(score([first, first, second])).toMatchObject({ matches: 1, unmatchedReadings: 2, missed: [0] })
  expect(score([first, second, { ...first, code: 2 }])).toMatchObject({ matches: 1, wrongAtCentre: [0] })
  expect(score([{ ...first, code: 607 }, { ...second, code: 0 }])).toMatchObject({
    matches: 0, unmatchedReadings: 2, missed: [0, 607], wrongAtCentre: [0, 607], misplaced: [0, 607],
  })
})

test('confirmed negatives count false positives while unknown and overloaded frames stay unscored', () => {
  const empty = scoreMarkers({ ...frame, marks: [] }, scan)
  const unknown = scoreMarkers({ ...frame, marks: null }, scan)
  const overloaded = scoreMarkers(frame, { ...scan, status: 'overloaded', readings: [] })
  expect(summarizeMarkers('fixture', [unknown, overloaded])).toMatchObject({
    scoredFrames: 0, uncertainFrames: 1, overloadedFrames: 1, precision: null, recall: null, maxErrorPx: null,
  })
  expect(summarizeMarkers('fixture', [empty, scoreMarkers(frame, { ...scan, readings: [first] }), unknown, overloaded]))
    .toMatchObject({ scoredFrames: 2, matches: 1, missed: 1, unmatchedReadings: 2, recall: .5, precision: 1 / 3, maxErrorPx: 0 })
})

test('independent reviewers can open photos in any order but cannot substitute or omit captures', () => {
  const other = { manifestSha256: 'c'.repeat(64), imageSha256: 'd'.repeat(64), marks: null }
  const reversed = file([other, frame])
  expect(markerAnnotations(reversed, [frame, other]).frames).toEqual([frame, other])
  expect(() => markerAnnotations(reversed, [frame])).toThrow()
  expect(() => markerAnnotations(reversed, [other, other])).toThrow()
  expect(() => markerAnnotations(file([frame]), [frame, other])).toThrow()
  expect(() => markerAnnotations(file([frame, { ...other, manifestSha256 }]), [frame, other])).toThrow()
})
