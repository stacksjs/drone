import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openHerdView } from '../../resources/functions/drone/agriculture/herd-client'
import { scanHerdPixels } from '../../resources/functions/drone/agriculture/herd-tiles'
import { createWildlifeGuard } from '../../resources/functions/drone/environment/wildlife'
import { parsePowerLineRecording } from '../../resources/functions/drone/inspection/power-line-evidence'
import { registeredGeoTiff } from '../../resources/functions/drone/mapping/geotiff'
import { openLabelPhoto } from '../../resources/functions/drone/mapping/marker-client'
import { createOpenFarmingClient } from '../../resources/functions/drone/openfarming/client'
import { readRecording } from '../../resources/functions/drone/openfarming/recorder'
import { sendRecordings } from '../../resources/functions/drone/openfarming/send'
import { csvCell, csvRow } from '../../resources/functions/drone/shared/csv'

describe('Chunk 6 domain correctness regressions', () => {
  test('openfarming sendRecordings preserves oversized (>8 MiB) recordings and only deletes genuinely incomplete metadata directories', async () => {
    const root = mkdtempSync(join(tmpdir(), 'drone-of-guard-'))
    try {
      const largeDir = join(root, 'flight-42')
      mkdirSync(largeDir, { mode: 0o700 })
      writeFileSync(join(largeDir, 'flight.json'), JSON.stringify({ version: 1, missionId: 42, startedAt: '2026-06-01T06:00:00.000Z' }))
      writeFileSync(join(largeDir, 'track.jsonl'), 'x'.repeat(8 * 1024 * 1024 + 64))
      const old = new Date(Date.now() - 600_000)
      utimesSync(largeDir, old, old)

      const cutOffDir = join(root, 'flight-43')
      mkdirSync(cutOffDir, { mode: 0o700 })
      utimesSync(cutOffDir, old, old)

      const client = createOpenFarmingClient({
        url: 'http://127.0.0.1:1',
        key: 'k'.repeat(48),
        fetch: (async () => Response.json({ ok: true })) as unknown as typeof fetch,
      })
      const report = await sendRecordings(root, client)
      expect(existsSync(largeDir)).toBe(true)
      expect(report.waiting).toContain(42)
      expect(existsSync(cutOffDir)).toBe(false)
    }
    finally { rmSync(root, { recursive: true, force: true }) }
  })

  test('openfarming readRecording rejects negative first track timestamps', () => {
    const root = mkdtempSync(join(tmpdir(), 'drone-of-neg-'))
    try {
      const dir = join(root, 'flight-9')
      mkdirSync(dir, { mode: 0o700 })
      writeFileSync(join(dir, 'flight.json'), JSON.stringify({ version: 1, missionId: 9, startedAt: '2026-06-01T06:00:00.000Z' }))
      writeFileSync(join(dir, 'track.jsonl'), '[-0.5,50,10,30,null,90]\n[0,50,10,30,null,90]\n[1,50,10,30,null,90]\n')
      const flight = readRecording(dir)
      expect(flight.points.map(p => p[0])).toEqual([0, 1])
    }
    finally { rmSync(root, { recursive: true, force: true }) }
  })

  test('scanHerdPixels reports inferenceError and stoppedReason instead of swallowing failures silently', async () => {
    const image = new Uint8ClampedArray(640 * 640 * 4)
    const failed = await scanHerdPixels(640, 640, image, async () => { throw new Error('onnx out of memory') })
    expect(failed.proposals).toBeNull()
    expect(failed.stoppedReason).toBe('inference-error')
    expect(failed.inferenceError).toBe('onnx out of memory')

    const controller = new AbortController()
    controller.abort()
    const aborted = await scanHerdPixels(640, 640, image, async () => new Float32Array(8400 * 85), controller.signal)
    expect(aborted.stoppedReason).toBe('aborted')
    expect(aborted.inferenceError).toBeNull()
  })

  test('browser PNG clients reject truncated (<24 byte) PNGs cleanly', async () => {
    const tinyPng = new File([new Uint8Array([0x89, 0x50, 0x4E, 0x47])], 'view.png', { type: 'image/png' })
    const sheet = new File([JSON.stringify({
      profile: 'herd-sheet-v1',
      photoSha256: 'a'.repeat(64),
      viewSha256: 'b'.repeat(64),
      width: 640,
      height: 640,
      blockId: 'block-1',
    })], 'herd-sheet.json', { type: 'application/json' })
    await expect(openHerdView([sheet, tinyPng])).rejects.toThrow(/Wrong view|Invalid/)

    const labelPng = new File([new Uint8Array([0x89, 0x50, 0x4E, 0x47])], 'image.png', { type: 'image/png' })
    const manifest = new File([JSON.stringify({
      profile: 'brown5-nearest-v1',
      width: 4056,
      height: 3040,
      imageSha256: 'a'.repeat(64),
    })], 'manifest.json', { type: 'application/json' })
    await expect(openLabelPhoto([labelPng, manifest])).rejects.toThrow('Invalid marker worksheet')
  })

  test('wildlife guard applies positionUncertaintyM vertically in both check() and checkRoute()', () => {
    const guard = createWildlifeGuard({
      revision: 1,
      clockUncertaintyMs: 0,
      species: {
        'nesting-bird': { horizontalM: 50, aboveM: 60, approachBandM: 20, maxApproachMps: 1, descentOverAnimal: 'forbidden', movementMps: 0 },
      },
    })
    guard.observe({ id: 'nest-one', speciesId: 'nesting-bird', positionM: [0, 0, 0], capturedAtMs: 1000, uncertaintyM: 5, source: 'operator', reporterId: 'ranger-one' })
    // 62 m above: clear of vertical exclusion with 0 uncertainty, excluded when vehicle uncertainty is 5 m (60 + 5 = 65 m).
    expect(guard.check(1000, [0, 0, -62], [0, 0, 0], 0).state).toBe('restricted')
    expect(guard.check(1000, [0, 0, -62], [0, 0, 0], 5).state).toBe('withdraw')
    expect(guard.checkRoute(1000, [[-10, 0, -62], [10, 0, -62]], 1, 0).clear).toBe(true)
    expect(guard.checkRoute(1000, [[-10, 0, -62], [10, 0, -62]], 1, 5)).toEqual({ clear: false, firstConflict: { index: 0, sightingId: 'nest-one' } })
  })

  test('parsePowerLineRecording enforces UTF-8 byte length and closed top-level keys', () => {
    // Multi-byte UTF-8 characters (3 bytes each): length < 8 MiB but UTF-8 byteLength > 8 MiB.
    const multiByte = '€'.repeat(3_000_000)
    expect(() => parsePowerLineRecording(multiByte)).toThrow('recording exceeds 8 MiB')
    expect(() => parsePowerLineRecording(JSON.stringify({ version: 1, extra: true }))).toThrow()
  })

  test('registeredGeoTiff returns portable Uint8Array and shared CSV helper quotes and neutralizes formulas', () => {
    const tif = registeredGeoTiff({ width: 2, height: 2, samplesPerSide: 1, cellMm: 100, westMm: 0, northMm: 200, crs: 'EPSG:32632' }, new Uint8Array(16))
    expect(tif).toBeInstanceOf(Uint8Array)
    const view = new DataView(tif.buffer, tif.byteOffset, tif.byteLength)
    expect(tif[0]).toBe(0x49)
    expect(tif[1]).toBe(0x49)
    expect(view.getUint16(2, true)).toBe(42)
    expect(view.getUint32(4, true)).toBe(8)

    expect(csvCell('=CMD|"/C calc"!A0')).toBe(`"'=CMD|""/C calc""!A0"`)
    expect(csvCell('+SUM(A1:A2)')).toBe(`'+SUM(A1:A2)`)
    expect(csvCell('-12.5')).toBe('-12.5')
    expect(csvCell(-12.5)).toBe('-12.5')
    expect(csvRow(['a,b', 'plain', '@evil', null])).toBe(`"a,b",plain,'@evil,`)
  })
})
