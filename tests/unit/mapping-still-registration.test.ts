import { expect, test } from 'bun:test'
import { pestHash } from '../../resources/functions/drone/agriculture/pests'
import { stillCampaignLimit, stillIds, stillWorksheet } from '../../resources/functions/drone/mapping/still-registration'

const route = pestHash('route')
const frames = Array.from({ length: 47 }, (_, i) => ({ directory: 'still-' + i, manifestSha256: pestHash('still-' + i) }))
const first = { visitId: 'first', sequence: 0, frames: frames.slice(0, 23) }
const second = { visitId: 'second', sequence: 1, frames: frames.slice(23, 46) }
const form = { profile: 'imx500-still-log-v1', routeSha256: route, geometry: 'declared-flat-undistorted',
  independence: 'declared-held-out', toleranceMm: 20, maxVisitSpanMs: 5000, visits: [first, second] }

test('reject over-budget visits across the whole registration before reading any source', () => {
  expect(stillCampaignLimit).toBe(46)
  expect(stillWorksheet(form, route).visits).toEqual([first, second])
  expect(() => stillWorksheet({ ...form, visits: [first, { ...second, frames: frames.slice(23) }] }, route)).toThrow('46 frames')
  for (const change of [{ sequence: 0 }, { visitId: first.visitId }, { frames: [] }, { frames: [first.frames[0]] },
    { frames: [{ ...second.frames[0], directory: '../other' }] }, { frames: [{ ...second.frames[0], directory: first.frames[0]!.directory }] },
    { frames: [{ ...second.frames[0], manifestSha256: first.frames[0]!.manifestSha256 }] },
    { frames: [{ ...second.frames[0], expected: [1] }] }]) {
    expect(() => stillWorksheet({ ...form, visits: [first, { ...second, ...change }] }, route)).toThrow()
  }
  for (const change of [{ routeSha256: pestHash('other') }, { geometry: null }, { independence: null }, { toleranceMm: 0 },
    { profile: 'field-6-visit-v1' }, { visits: [second] }])
    expect(() => stillWorksheet({ ...form, ...change }, route)).toThrow()
})

test('portable identifiers bind each full-resolution exposure to its original and corrected pixels', () => {
  const origin = { profile: 'imx500-full-still-v1', requestId: 'session:1', frameSha256: pestHash('frame'),
    calibrationSha256: pestHash('lens'), captureSha256: pestHash('capture'), jpegSha256: pestHash('jpeg') }
  const png = pestHash('png')
  const ids = stillIds(origin, png)
  expect(ids.captureId).toBe('f-' + origin.frameSha256.slice(0, 62))
  expect(stillIds(origin, pestHash('changed')).triggerId).not.toBe(ids.triggerId)
  for (const key of ['frameSha256', 'calibrationSha256', 'captureSha256', 'jpegSha256']) {
    expect(stillIds({ ...origin, [key]: pestHash('changed') }, png).triggerId).not.toBe(ids.triggerId)
    expect(() => stillIds({ ...origin, [key]: 'invalid' }, png)).toThrow()
  }
  for (const change of [{ profile: 'unknown' }, { requestId: 'session:2' }, { requestId: 'bad/path:1' }, { healthReview: false }])
    expect(() => stillIds({ ...origin, ...change }, png)).toThrow()
})
