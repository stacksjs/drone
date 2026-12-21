import { expect, test } from 'bun:test'
import { createCalibratedCamera } from '../../resources/functions/drone/camera/calibrated'
import { exampleVisionCalibration, exampleVisionValidation } from '../../resources/functions/drone/vision/fixtures'

test('cropped still lookup preserves Brown5 source pixels and masks across the raster boundary', () => {
  const lens = exampleVisionCalibration()
  lens.output = { width: 640, height: 480, crop: [40, 20, 1280, 960] }
  lens.intrinsics = { width: 1400, height: 1000, cx: 680, cy: 500, fx: 800, fy: 800, distortion: [0.04, 0.001, 0.002, -0.001, 0.0001] }
  const samples = exampleVisionValidation()
  const camera = createCalibratedCamera(lens, samples)
  const { width, height } = lens.output
  const { offsets, masked } = camera.sourceOffsets()
  // Frozen little-endian RGBA offsets from the original scalar projection at a884ff50.
  expect(Bun.SHA256.hash(offsets, 'hex')).toBe('40faa2927515f3186c7d03e21f3e41fd27aa712b4354dded8831d398e84f6495')
  let gaps = 0
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const pixel = camera.sourcePixel(col + 0.5, row + 0.5)
      const valid = pixel && pixel[0] < width && pixel[1] < height
      if (!valid) gaps++
      expect(offsets[row * width + col]).toBe(valid ? 4 * (width * Math.floor(pixel[1]) + Math.floor(pixel[0])) : -1)
    }
  }
  expect(masked).toBe(gaps)
  expect(masked).toBeGreaterThan(0)
  expect(masked).toBeLessThan(offsets.length)
})
