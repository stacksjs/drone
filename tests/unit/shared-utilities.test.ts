import { describe, expect, test } from 'bun:test'
import { wrapAngleRad } from '../../resources/functions/drone/internal/math'
import { parseStrictUtcIso, readBoundedUtf8File } from '../../resources/functions/drone/shared/browser-files'
import { sha256Hex } from '../../resources/functions/drone/shared/digest'
import { sha256HexWeb } from '../../resources/functions/drone/shared/digest-web'
import { quotedJsonBytes, validatePlainData } from '../../resources/functions/drone/shared/plain-data'

describe('Chunk 8 shared math, plain-data, digest, and browser-file utilities', () => {
  test('wrapAngleRad normalizes angles into (-pi, pi]', () => {
    expect(wrapAngleRad(0)).toBeCloseTo(0, 12)
    expect(wrapAngleRad(3 * Math.PI)).toBeCloseTo(Math.PI, 12)
    expect(wrapAngleRad(-3 * Math.PI / 2)).toBeCloseTo(Math.PI / 2, 12)
  })

  test('validatePlainData enforces shadowed TypedArray getters, symbols, non-enumerables, and cycles', () => {
    const fail = (reason: string): never => { throw new TypeError(reason) }
    const baseLimits = { maxNodes: 1000, maxDepth: 16, allowTypedArrays: 'uint8-uint16' as const, onError: fail }

    expect(() => validatePlainData({ ok: true, items: [1, 'two', new Uint8Array([1, 2])] }, baseLimits)).not.toThrow()

    // Shadowed TypedArray length getter
    const shadowed = new Uint8Array(4)
    Object.defineProperty(shadowed, 'length', { get: () => 0 })
    expect(() => validatePlainData({ pixels: shadowed }, baseLimits)).toThrow('shadowed raster accessors')

    // Symbol property on object
    const sym = { a: 1, [Symbol('hidden')]: 2 }
    expect(() => validatePlainData(sym, baseLimits)).toThrow('symbolic recording fields')

    // Non-enumerable property on object
    const nonEnum: Record<string, unknown> = { a: 1 }
    Object.defineProperty(nonEnum, 'secret', { value: 2, enumerable: false })
    expect(() => validatePlainData(nonEnum, baseLimits)).toThrow('non-enumerable recording fields')

    // Cyclic object
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(() => validatePlainData(cyclic, baseLimits)).toThrow('cyclic recording')

    expect(quotedJsonBytes('hello')).toBe(7)
    expect(quotedJsonBytes('a"b')).toBe(6)
  })

  test('sha256Hex and sha256HexWeb match identically on text, bytes, and pure-TS fallback', async () => {
    const expected = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'
    const emptyExpected = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    const longInput = 'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'
    const longExpected = '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
    expect(sha256Hex('hello')).toBe(expected)
    expect(await sha256HexWeb('hello')).toBe(expected)
    expect(await sha256HexWeb(new TextEncoder().encode('hello'))).toBe(expected)

    const originalSubtle = Object.getOwnPropertyDescriptor(globalThis.crypto, 'subtle')
    try {
      Object.defineProperty(globalThis.crypto, 'subtle', { value: undefined, configurable: true })
      expect(await sha256HexWeb('')).toBe(emptyExpected)
      expect(await sha256HexWeb('hello')).toBe(expected)
      expect(await sha256HexWeb(longInput)).toBe(longExpected)
      expect(await sha256HexWeb(new TextEncoder().encode(longInput))).toBe(longExpected)
    }
    finally {
      if (originalSubtle) Object.defineProperty(globalThis.crypto, 'subtle', originalSubtle)
      else Reflect.deleteProperty(globalThis.crypto, 'subtle')
    }
    expect(globalThis.crypto.subtle).toBeDefined()
  })

  test('readBoundedUtf8File and parseStrictUtcIso validate bounds and canonical timestamps', async () => {
    const ok = new File(['{"a":1}'], 'test.json', { type: 'application/json' })
    expect(await readBoundedUtf8File(ok, 1024)).toBe('{"a":1}')
    const empty = new File([], 'empty.json')
    await expect(readBoundedUtf8File(empty, 1024)).rejects.toThrow()
    const oversized = new File(['x'.repeat(20)], 'big.json')
    await expect(readBoundedUtf8File(oversized, 10)).rejects.toThrow()

    expect(parseStrictUtcIso('2026-06-01T12:00:00Z')).toBe(Date.parse('2026-06-01T12:00:00.000Z'))
    expect(parseStrictUtcIso('2026-06-01T12:00:00.123Z')).toBe(Date.parse('2026-06-01T12:00:00.123Z'))
    expect(parseStrictUtcIso('2026-02-31T12:00:00Z')).toBeNull()
    expect(parseStrictUtcIso('2026-06-01T12:00:00+02:00')).toBeNull()
  })
})
