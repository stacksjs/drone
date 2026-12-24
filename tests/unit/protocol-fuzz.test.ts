import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { createMavlinkStreamDecoder, decodeDatagram, encodeFrame, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import { commandFrame, decodeRuntimeFrame, encodeRuntimeFrame, runtimeProtocol } from '../../resources/functions/drone/runtime/protocol'
import { importGeoTiffSurface } from '../../resources/functions/drone/volumes/geotiff'
import { importLasSurface } from '../../resources/functions/drone/volumes/las'

function mulberry32(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function randomBytes(rng: () => number, length: number): Uint8Array {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) out[i] = Math.floor(rng() * 256)
  return out
}

describe('deterministic protocol and binary decoder fuzzing', () => {
  test('mavlink datagram and stream decoders never throw on arbitrary or mutated frames and recover valid frames', () => {
    const rng = mulberry32(0xC0FFEE11)
    const heartbeat = new Uint8Array(9)
    heartbeat[8] = 3
    const validV1 = encodeFrame(0, heartbeat, 17, 1, 1)
    const validV2 = encodeFrameV2(0, heartbeat, 18, 1, 1)

    for (let i = 0; i < 200; i++) {
      const noise = randomBytes(rng, Math.floor(rng() * 128))
      expect(() => decodeDatagram(noise)).not.toThrow()
      const streamNoise = createMavlinkStreamDecoder()
      expect(() => streamNoise.push(noise)).not.toThrow()

      // Non-magic prefix bytes must always resync cleanly onto both v1 and v2 frames.
      const safePrefix = noise.map(b => (b === 0xFE || b === 0xFD ? 0x00 : b))
      const combined = new Uint8Array(safePrefix.length + validV1.length + validV2.length)
      combined.set(safePrefix, 0)
      combined.set(validV1, safePrefix.length)
      combined.set(validV2, safePrefix.length + validV1.length)
      const frames = decodeDatagram(combined)
      expect(frames.some(frame => frame.id === 0 && frame.sequence === 17)).toBe(true)
      expect(frames.some(frame => frame.id === 0 && frame.sequence === 18)).toBe(true)

      const stream = createMavlinkStreamDecoder()
      const streamed = []
      for (let pos = 0; pos < combined.length;) {
        const step = 1 + Math.floor(rng() * 11)
        streamed.push(...stream.push(combined.subarray(pos, pos + step)))
        pos += step
      }
      expect(streamed.some(frame => frame.id === 0 && frame.sequence === 18)).toBe(true)
    }

    // Mutate single bits in a valid frame and ensure corrupted frames are never accepted.
    for (let bit = 0; bit < validV2.length * 8; bit++) {
      const mutated = new Uint8Array(validV2)
      mutated[bit >> 3] = mutated[bit >> 3]! ^ (1 << (bit & 7))
      const decoded = decodeDatagram(mutated)
      expect(decoded.length).toBe(0)
    }
  })

  test('runtime wire decoder roundtrips valid frames and rejects mutated or random 64-byte packets', () => {
    const rng = mulberry32(0xD00DFEED)
    const valid = encodeRuntimeFrame(commandFrame('hello', 42, 7n, 99n, 123456n, 50000))
    expect(valid.length).toBe(runtimeProtocol.frameBytes)
    const decoded = decodeRuntimeFrame(valid)
    expect(decoded.sequence).toBe(42)
    expect(decoded.bootId).toBe(7n)
    expect(decoded.sessionId).toBe(99n)

    for (let byteIndex = 0; byteIndex < valid.length; byteIndex++) {
      const corrupted = new Uint8Array(valid)
      corrupted[byteIndex] = corrupted[byteIndex]! ^ 0x55
      expect(() => decodeRuntimeFrame(corrupted)).toThrow()
    }

    for (let i = 0; i < 200; i++) {
      const junk = randomBytes(rng, i % 3 === 0 ? 64 : Math.floor(rng() * 80))
      expect(() => decodeRuntimeFrame(junk)).toThrow()
    }
  })

  test('LAS and GeoTIFF binary importers fail closed on mutated/random inputs without hangs', async () => {
    const rng = mulberry32(0x1A571FF)
    for (let i = 0; i < 40; i++) {
      const bytes = randomBytes(rng, 16 + Math.floor(rng() * 320))
      if (i % 2 === 0 && bytes.length >= 4) bytes.set([0x4C, 0x41, 0x53, 0x46], 0) // 'LASF'
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      const lasDecl = JSON.stringify({
        version: 1,
        name: 'fuzz-las',
        sourceSha256: sha256,
        cellSizeM: 1,
        reference: { crs: 'EPSG:32610', horizontalUnits: 'metres', verticalUnits: 'metres', verticalDatum: 'WGS84-ellipsoid', elevationSign: 'up' },
        provenance: { evidence: 'synthetic', capturedAtIso: '2026-01-01T00:00:00Z', instrument: 'fuzz', verticalUncertaintyM: 0.05 },
        classes: [2],
        returns: 'all',
        syntheticPoints: 'exclude',
      })
      await expect(importLasSurface(bytes, lasDecl)).rejects.toThrow()

      if (bytes.length >= 4) bytes.set(i % 2 === 0 ? [0x49, 0x49, 0x2A, 0x00] : [0x4D, 0x4D, 0x00, 0x2A], 0)
      const tiffSha = createHash('sha256').update(bytes).digest('hex')
      const tiffDecl = JSON.stringify({
        version: 1,
        name: 'fuzz-geotiff',
        sourceSha256: tiffSha,
        reference: { crs: 'EPSG:32610', horizontalUnits: 'metres', verticalUnits: 'metres', verticalDatum: 'WGS84-ellipsoid', elevationSign: 'up' },
        provenance: { evidence: 'synthetic', capturedAtIso: '2026-01-01T00:00:00Z', instrument: 'fuzz', verticalUncertaintyM: 0.05 },
      })
      await expect(importGeoTiffSurface(bytes, tiffDecl)).rejects.toThrow()
    }
  })
})
