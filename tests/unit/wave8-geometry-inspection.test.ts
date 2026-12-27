import { describe, expect, it } from 'bun:test'
import { jpegFrame } from '../../resources/functions/drone/agriculture/herd-jpeg'
import { soilPosition } from '../../resources/functions/drone/agriculture/soil-reading'
import { columnCrossing, examplePowerLineFlight, lineCamera } from '../../resources/functions/drone/inspection/power-line-flight'
import { createPowerLineGeometry } from '../../resources/functions/drone/inspection/power-line'
import { exampleSurveyConfig } from '../../resources/functions/drone/mapping/fixtures'
import { intersectSurveyRay } from '../../resources/functions/drone/mapping/geometry'
import { indexGeoTiff, registeredGeoTiff } from '../../resources/functions/drone/mapping/geotiff'
import { volumeTriangulateRing } from '../../resources/functions/drone/volumes/geometry'

describe('Wave 8 Chunk 8: computational geometry, volumes, inspection and binary parsers', () => {
  it('W8-8.5: volumeTriangulateRing retains valid thin final triangles above 1e-15 m^2', () => {
    const thin: [number, number][] = [[0, 0], [1, 0], [0, 1e-10]]
    const tris = volumeTriangulateRing(thin)
    expect(tris.length).toBe(1)
  })

  it('W8-8.8: columnCrossing locates visible conductor span even when aroundM is behind camera', () => {
    const cfg = examplePowerLineFlight()
    const geom = createPowerLineGeometry(cfg.line)
    const k = geom.conductors[0]!
    // Towers run along +N from -25 to +25 at E=-14; camera at [0, -6.5, -10] yaw=-0.6 looks toward +N,-E
    const cam = lineCamera([0, -6.5, -10], -0.6, 0, 1500)
    expect(cam.project(geom.conductorPoint(k, 18, 0)).depth).toBeLessThanOrEqual(0)
    const target = cam.project(geom.conductorPoint(k, 25, 0))
    expect(target.depth).toBeGreaterThan(0)
    const hit = columnCrossing(geom, k, 0, cam, target.x, 18, 1500)
    expect(hit).not.toBeNull()
    expect(hit!.alongM).toBeCloseTo(25, 2)
  })

  it('W8-8.10: jpegFrame rejects multi-FF zero stuffing and TEM markers in entropy scan mode', () => {
    // Minimal valid SOF0 + SOS + scan + EOI frame
    const makeJpeg = (scanBytes: number[]) => new Uint8Array([
      0xFF, 0xD8, // SOI
      0xFF, 0xC0, 0x00, 0x0B, 0x08, 0x00, 0x04, 0x00, 0x04, 0x01, 0x01, 0x11, 0x00, // SOF0 4x4 1-comp
      0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00, // SOS
      ...scanBytes,
      0xFF, 0xD9, // EOI
    ])
    // Single 0xFF 0x00 byte stuffing is valid
    expect(jpegFrame(makeJpeg([0x12, 0xFF, 0x00, 0x34]))).toEqual({ width: 4, height: 4 })
    // Multiple 0xFF bytes followed by 0x00 is illegal in entropy scan
    expect(() => jpegFrame(makeJpeg([0x12, 0xFF, 0xFF, 0x00, 0x34]))).toThrow('Unsupported herd JPEG')
    // TEM (0xFF 0x01) inside entropy scan is rejected
    expect(() => jpegFrame(makeJpeg([0x12, 0xFF, 0x01, 0x34]))).toThrow('Unsupported herd JPEG')
  })

  it('W8-8.11: GeoTIFF emits baseline resolution tags (282, 283, 296) and linear metres GeoKey 3076=9001', () => {
    const plan = { width: 2, height: 2, samplesPerSide: 1, cellMm: 500, westMm: 500000000, northMm: 4100000000, crs: 'EPSG:32611' }
    for (const tif of [registeredGeoTiff(plan, new Uint8Array(16)), indexGeoTiff(plan, new Uint8Array(16))]) {
      const view = new DataView(tif.buffer, tif.byteOffset, tif.byteLength)
      const dir = view.getUint32(4, true)
      const count = view.getUint16(dir, true)
      const tags = new Map<number, { type: number, count: number, valOrOff: number }>()
      for (let i = 0; i < count; i++) {
        const entry = dir + 2 + i * 12
        tags.set(view.getUint16(entry, true), {
          type: view.getUint16(entry + 2, true),
          count: view.getUint32(entry + 4, true),
          valOrOff: view.getUint32(entry + 8, true),
        })
      }
      expect(tags.get(282)?.type).toBe(5)
      expect(tags.get(282)?.count).toBe(1)
      expect(tags.get(283)?.type).toBe(5)
      expect(tags.get(296)?.valOrOff).toBe(1)
      const gkOff = tags.get(34735)!.valOrOff
      expect(view.getUint16(gkOff + 6, true)).toBe(4) // 4 GeoKeys
      expect(view.getUint16(gkOff + 30, true)).toBe(32611)
      expect(view.getUint16(gkOff + 32, true)).toBe(3076)
      expect(view.getUint16(gkOff + 38, true)).toBe(9001)
    }
  })

  it('W8-8.12: soilPosition handles tiny near-equator northM without commonScale overflow', () => {
    const grid = { westM: 500000, southM: 0, width: 2, height: 2, cellSizeM: 10, depthMm: 150, approvedAtMs: 1000 }
    const pos = soilPosition(grid, 2, 500005, 1e-70, 0)
    expect(pos.inside).toBe(false)
  })

  it('W8-8.14: intersectSurveyRay validates finite heldOut depths and does not serve stale mutable cache', () => {
    const cfg = exampleSurveyConfig()
    const depths = cfg.heldOut.map(h => h.opticalDepthM)
    const midDepth = (Math.min(...depths) + Math.max(...depths)) / 2
    const originZ = cfg.terrain.downAtOriginM - midDepth
    const hit = intersectSurveyRay(cfg, [0, 0, originZ], [0, 0, 1])
    expect(hit[2]).toBeCloseTo(cfg.terrain.downAtOriginM, 6)
    // Mutating mutable heldOut array in-place must be reflected immediately
    cfg.heldOut[0]!.opticalDepthM = Number.NaN
    expect(() => intersectSurveyRay(cfg, [0, 0, originZ], [0, 0, 1])).toThrow('Invalid held-out optical depth')
  })
})
