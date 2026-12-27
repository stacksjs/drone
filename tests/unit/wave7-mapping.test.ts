import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeCompletedArtifact } from '../../resources/functions/artifacts/completed-directory'
import { fieldPlot } from '../../resources/functions/drone/agriculture/field-plot'
import { scanHerdPixels } from '../../resources/functions/drone/agriculture/herd-tiles'
import { indexBlocks } from '../../resources/functions/drone/agriculture/index-blocks'
import { piSeriesMonitor } from '../../resources/functions/drone/agriculture/pi-health'
import { soilPosition } from '../../resources/functions/drone/agriculture/soil-reading'
import { parseStrictNumber } from '../../resources/functions/drone/shared/workspace-format'
import { validateVolumeRequest } from '../../resources/functions/drone/volumes/validation'

describe('Wave 7 Chunk 7 mapping, artifacts and validation hardening', () => {
  test('writeCompletedArtifact rejects getter traps on entry paths and options', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'w7-artifact-'))
    try {
      let reads = 0
      const trickyEntry = { contents: 'ok' } as any
      Object.defineProperty(trickyEntry, 'path', {
        enumerable: true,
        get() { return ++reads === 1 ? 'safe.txt' : '../escape.txt' },
      })
      await expect(writeCompletedArtifact(join(dir, 'out'), [trickyEntry], '{"ok":true}\n')).rejects.toThrow(/Invalid artifact entry/)
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('scanHerdPixels rejects Math.exp overflow detector boxes and SharedArrayBuffer images', async () => {
    const rgba = new Uint8ClampedArray(640 * 640 * 4)
    const raw = new Float32Array(8400 * 85)
    raw[4] = 0.9
    raw[5 + 19] = 0.9
    raw[2] = 706 // exp(706) * 4 is finite, * 1000 overflows to Infinity
    raw[3] = 0
    await expect(scanHerdPixels(640, 640, rgba, async () => raw)).rejects.toThrow(/Invalid detector box/)

    const shared = new Uint8ClampedArray(new SharedArrayBuffer(640 * 640 * 4))
    await expect(scanHerdPixels(640, 640, shared, async () => new Float32Array(8400 * 85))).rejects.toThrow(/Incomplete photo/)
  })

  test('indexBlocks supports plain Uint8Array and rejects SharedArrayBuffer', () => {
    const buf = new ArrayBuffer(4 * 4)
    const view = new DataView(buf)
    view.setFloat32(0, 0.5, true)
    view.setFloat32(4, 0.75, true)
    view.setFloat32(8, Number.NaN, true)
    view.setFloat32(12, 0.25, true)
    const grid = {
      source: 'synthetic', visit: 'v1', crs: 'EPSG:32610',
      width: 2, height: 2, westM: 500000, northM: 4100000, pitchM: 1, inputSha256: 'a'.repeat(64),
    }
    const result = indexBlocks('2', new Uint8Array(buf), grid)
    expect(result.summary.partial).toBe(1)

    const shared = new Uint8Array(new SharedArrayBuffer(16))
    expect(() => indexBlocks('2', shared, grid)).toThrow(/Invalid index grid/)
  })

  test('soilPosition accepts valid tiny positive bounds without exponent overflow', () => {
    const grid = { westM: 500000, southM: 4100000, width: 10, height: 10, cellSizeM: 10, depthMm: 200, approvedAtMs: 1000 }
    const pos = soilPosition(grid, 0, 500005, 4100095, 1e-70, { mapErrorM: 1e-80 })
    expect(pos).toEqual({ inside: true, registered: true })
  })

  test('piSeriesMonitor rejects mixed memory presence across checkpoints', () => {
    let i = 0
    const monitor = piSeriesMonitor('Raspberry Pi 5', () => ({
      mask: 0, active: [], history: [], unknownBits: 0, externalVolts: 5.05, socCelsius: 48,
      ...(i++ === 0 ? {} : { memory: { rssBytes: 1024, totalBytes: 8192, availableBytes: 4096 } }),
    }) as any, () => i * 100)
    monitor.sample(0)
    expect(() => monitor.sample(1)).toThrow()
  })

  test('fieldPlot rejects non-finite or out-of-range coordinates', () => {
    expect(() => fieldPlot([{ paths: [[[Number.NaN, 37]]] }])).toThrow(/Invalid plot coordinate/)
    expect(() => fieldPlot([{ paths: [[[181, 37]]] }])).toThrow(/Invalid plot coordinate/)
    expect(() => fieldPlot([{ paths: [[[-120, 91]]] }])).toThrow(/Invalid plot coordinate/)
  })

  test('parseStrictNumber rejects non-decimal radix prefixes and Infinity', () => {
    expect(parseStrictNumber('12.5')).toBe(12.5)
    expect(parseStrictNumber('-3e-2')).toBeCloseTo(-0.03)
    expect(Number.isNaN(parseStrictNumber('0x10'))).toBe(true)
    expect(Number.isNaN(parseStrictNumber('0b11'))).toBe(true)
    expect(Number.isNaN(parseStrictNumber('0o7'))).toBe(true)
    expect(Number.isNaN(parseStrictNumber('Infinity'))).toBe(true)
    expect(Number.isNaN(parseStrictNumber('1e309'))).toBe(true)
  })

  test('validateVolumeRequest rejects getter-backed records', () => {
    const tricky: Record<string, unknown> = { version: 1, surface: {}, boundary: {}, base: {}, reference: null }
    Object.defineProperty(tricky, 'id', { enumerable: true, get: () => 'v1' })
    expect(() => validateVolumeRequest(tricky)).toThrow(/Volume input/)
  })
})
