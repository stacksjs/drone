import { expect, test } from 'bun:test'
import { rasterPreviewDataUri } from '../../resources/functions/drone/presentation/raster'

test('bounded raster previews preserve opaque and transparent source pixels with exact row runs', () => {
  const source = new Uint8Array([255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 128])
  const svg = decodeURIComponent(rasterPreviewDataUri(3, 1, source))
  expect(svg).toContain('fill="#ff0000" d="M0 0h2v1H0z"')
  expect(svg).toContain('fill="#0000ff80" d="M2 0h1v1H2z"')
  expect(() => rasterPreviewDataUri(0, 1, source)).toThrow()
  expect(() => rasterPreviewDataUri(3, 2, source)).toThrow()
  expect(() => rasterPreviewDataUri(65537, 1, new Uint8Array(65537 * 4))).toThrow()
})

test('large raster previews emit compact 32-bit BGRA BMP data URIs instead of thousands of SVG paths', () => {
  const width = 32, height = 16
  const pixels = new Uint8Array(width * height * 4)
  pixels.set([10, 20, 30, 128], 0)
  pixels.set([200, 150, 100, 255], (width * height - 1) * 4)
  const uri = rasterPreviewDataUri(width, height, pixels)
  expect(uri.startsWith('data:image/bmp;base64,')).toBe(true)
  const bytes = Buffer.from(uri.slice('data:image/bmp;base64,'.length), 'base64')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  expect(bytes[0]).toBe(0x42)
  expect(bytes[1]).toBe(0x4D)
  expect(view.getInt32(18, true)).toBe(width)
  expect(view.getInt32(22, true)).toBe(-height)
  expect(bytes.length).toBe(122 + width * height * 4)
  // First pixel BGRA = [30, 20, 10, 128]
  expect([...bytes.subarray(122, 126)]).toEqual([30, 20, 10, 128])
  // Last pixel BGRA = [100, 150, 200, 255]
  expect([...bytes.subarray(bytes.length - 4)]).toEqual([100, 150, 200, 255])
})
