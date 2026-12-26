import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { createMavlinkStreamDecoder, decodeDatagram, encodeFrame, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import { commandFrame, decodeRuntimeFrame, encodeRuntimeFrame, runtimeProtocol } from '../../resources/functions/drone/runtime/protocol'
import { importGeoTiffSurface } from '../../resources/functions/drone/volumes/geotiff'
import { importLasSurface } from '../../resources/functions/drone/volumes/las'
import { primaryGeoTiffBytes, primaryGeoTiffMetadata } from '../fixtures/volumes/geotiff'
import { primaryLasBytes, primaryLasDeclaration } from '../fixtures/volumes/las'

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
    const baseLas = primaryLasBytes()
    const baseLasDecl = JSON.parse(primaryLasDeclaration()) as { metadata: { provenance: { sourceSha256: string } } }
    const baseTiff = primaryGeoTiffBytes()

    const lasDeclFor = (bytes: Uint8Array) => {
      const decl = structuredClone(baseLasDecl)
      decl.metadata.provenance.sourceSha256 = createHash('sha256').update(bytes).digest('hex')
      return JSON.stringify(decl)
    }
    const tiffDeclFor = (bytes: Uint8Array) => JSON.stringify({
      version: 1,
      profile: 'classic-le-f32-utm-area-v1',
      sampleMeaning: 'cell-elevation-metres-up',
      interpretation: 'piecewise-constant-cell-elevation',
      metadata: primaryGeoTiffMetadata(createHash('sha256').update(bytes).digest('hex')),
    })

    // 1. Arbitrary bytes with valid LAS / GeoTIFF declarations hit the binary parsers (not schema validation).
    for (let i = 0; i < 40; i++) {
      const bytes = randomBytes(rng, 16 + Math.floor(rng() * 320))
      if (i % 2 === 0 && bytes.length >= 4) bytes.set([0x4C, 0x41, 0x53, 0x46], 0) // 'LASF'
      await expect(importLasSurface(bytes, lasDeclFor(bytes))).rejects.toThrow(/^las-surface-/)

      if (bytes.length >= 4) bytes.set(i % 2 === 0 ? [0x49, 0x49, 0x2A, 0x00] : [0x4D, 0x4D, 0x00, 0x2A], 0)
      await expect(importGeoTiffSurface(bytes, tiffDeclFor(bytes))).rejects.toThrow(/^geotiff-surface-/)
    }

    // 2. Bit-mutated valid LAS header/point bytes and GeoTIFF header/IFD bytes either fail closed or return valid finite surfaces.
    for (let i = 0; i < 30; i++) {
      const lasMut = new Uint8Array(baseLas)
      const lasPos = Math.floor(rng() * Math.min(lasMut.length, 227)) // header region
      lasMut[lasPos] = lasMut[lasPos]! ^ (1 << (i % 8))
      try {
        const parsed = await importLasSurface(lasMut, lasDeclFor(lasMut))
        expect(parsed.surface.geometry.rows.length).toBeGreaterThan(0)
      }
      catch (err) {
        expect(err instanceof Error && /^las-surface-/.test(err.message)).toBe(true)
      }

      const tiffMut = new Uint8Array(baseTiff)
      const tiffPos = Math.floor(rng() * Math.min(tiffMut.length, 240)) // header/IFD region
      tiffMut[tiffPos] = tiffMut[tiffPos]! ^ (1 << (i % 8))
      try {
        const parsed = await importGeoTiffSurface(tiffMut, tiffDeclFor(tiffMut))
        expect(parsed.geometry.rows.length).toBeGreaterThan(0)
      }
      catch (err) {
        expect(err instanceof Error && /^geotiff-surface-/.test(err.message)).toBe(true)
      }
    }
  })
})
