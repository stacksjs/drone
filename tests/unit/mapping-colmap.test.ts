import { expect, test } from 'bun:test'
import { bearingErrorDeg, colmapIntrinsics, colmapPose, scoreFlatSurvey } from '../../resources/functions/drone/mapping/colmap-fixture'
import { exampleSurveyConfig } from '../../resources/functions/drone/mapping/fixtures'

test('COLMAP uses output pixels, crop origin and only representable distortion terms', () => {
  const camera = exampleSurveyConfig().calibration
  expect(colmapIntrinsics(camera)).toEqual([60, 60, 48, 36, 0.04, 0, 0, 0])
  camera.output = { width: 100, height: 90, crop: [120, 40, 400, 300] }
  camera.intrinsics.distortion = [0.01, 0.02, 0.03, 0.04, 0]
  expect(colmapIntrinsics(camera)).toEqual([100, 120, 50, 60, 0.01, 0.02, 0.03, 0.04])
  camera.intrinsics.distortion[4] = 0.01
  expect(() => colmapIntrinsics(camera)).toThrow()
})

test('survey pose maps a NED world point into camera axes with the lever arm applied once', () => {
  const camera = exampleSurveyConfig().calibration
  const s = Math.SQRT1_2
  // Body rolled 90 degrees. The mount maps optical X to negative body Y.
  // In NED, optical X points up, Y north and Z west.
  const pose = colmapPose(camera, { quaternionWxyz: [s, s, 0, 0], cameraPositionM: [1, 2, -3] })
  const expected = [0.5, -0.5, -0.5, 0.5, -3, -1, 2]
  for (const [i, value] of expected.entries()) expect(pose[i]).toBeCloseTo(value, 12)
})

test('camera bearing comparison removes world similarity but exposes reversed and sideways baselines', () => {
  const origin = [1, 0, 0, 0, 0, 0, 0] as const
  const east = [1, 0, 0, 0, 0, -1, 0] as const
  const s = Math.SQRT1_2
  expect(bearingErrorDeg([origin, east], [[s, 0, 0, s, 7, 4, 2], [s, 0, 0, s, 7, 1, 2]])).toBeCloseTo(0, 5)
  expect(bearingErrorDeg([origin, east], [east, origin])).toBeCloseTo(180)
  expect(bearingErrorDeg([origin, east], [origin, [1, 0, 0, 0, -2, 0, 0]])).toBeCloseTo(90)
  expect(() => bearingErrorDeg([origin, east], [origin, origin])).toThrow()
})

test('a small pixel error can hide a large plane error and unused images stay visible', () => {
  const ids = new Set([3, 5, 8])
  const point = '17 1 2 -12 44 50 70 0.2 3 6 5 9 3 7'
  const other = '18 2 3 0.1 44 50 70 0.3 3 2 5 3'
  expect(scoreFlatSurvey(['# test', point, other, ''].join('\n'), ids)).toEqual({
    points: 2, imagesWithTracks: 2, imagesWithoutTracks: 1, p50AbsDownM: 0.1,
    p95AbsDownM: 12, maxAbsDownM: 12, over10cm: 1, over10cmBelowOnePixel: 1,
  })
  for (const bad of ['', point + '\n' + point, point + '\n' + other.replace('5 3', '5 9'),
    point.replace('5 9', '3 9'), point.replace('5 9', '4 9'), point.replace('-12', 'NaN'), point + ' 8'])
    expect(() => scoreFlatSurvey(bad, ids)).toThrow()
})
