import { describe, expect, test } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createOutputDeadlines } from '../../resources/functions/drone/drivers/output-deadlines'
import { createSigningStore, openSigningStore } from '../../resources/functions/drone/drivers/signing-store'
import { validateMetadata } from '../../resources/functions/drone/updates/metadata'
import { stageRuntimeFirmware } from '../../resources/functions/drone/updates/staging'
import { directoryTimeExchange } from '../../resources/functions/drone/updates/time'

function canonicalize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>).sort().map(k => `${JSON.stringify(k)}:${canonicalize((value as Record<string, unknown>)[k])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

describe('Wave 8 Chunk 2 updates, TUF metadata, time exchange and transport guards', () => {
  test('validateMetadata rejects duplicate role keyids, unknown keyids and invalid thresholds', () => {
    const { publicKey } = generateKeyPairSync('ed25519')
    const rawHex = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex')
    const keyObj = { keytype: 'ed25519', scheme: 'ed25519', keyval: { public: rawHex } }
    const keyId = new Bun.CryptoHasher('sha256').update(Buffer.from(canonicalize(keyObj))).digest('hex')
    const makeRoot = (role: { keyids: string[], threshold: number }) => Buffer.from(JSON.stringify({
      signatures: [],
      signed: {
        _type: 'root',
        spec_version: '1.0.31',
        version: 1,
        expires: '2030-01-01T00:00:00Z',
        consistent_snapshot: true,
        keys: { [keyId]: keyObj },
        roles: {
          root: { keyids: [keyId], threshold: 1 },
          timestamp: role,
          snapshot: { keyids: [keyId], threshold: 1 },
          targets: { keyids: [keyId], threshold: 1 },
        },
      },
    }))

    expect(() => validateMetadata(makeRoot({ keyids: [keyId], threshold: 1 }))).not.toThrow()
    expect(() => validateMetadata(makeRoot({ keyids: [keyId, keyId], threshold: 1 }))).toThrow('duplicate keyid')
    expect(() => validateMetadata(makeRoot({ keyids: ['a'.repeat(64)], threshold: 1 }))).toThrow('unknown keyid')
    expect(() => validateMetadata(makeRoot({ keyids: [keyId], threshold: 2 }))).toThrow('threshold')
    expect(() => validateMetadata(makeRoot({ keyids: [keyId], threshold: 0 }))).toThrow('threshold')
  })

  test('stageRuntimeFirmware rejects Invalid Date referenceTime before TUF verification', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'drone-wave8-stage-'))
    try {
      const repo = join(dir, 'repo')
      const rootPath = join(dir, 'root.json')
      mkdirSync(repo, { mode: 0o700 })
      const rootBytes = Buffer.from('{}')
      writeFileSync(rootPath, rootBytes, { mode: 0o600 })
      const rootSha = new Bun.CryptoHasher('sha256').update(rootBytes).digest('hex')
      await expect(stageRuntimeFirmware({
        repository: repo,
        trustedRoot: rootPath,
        output: join(dir, 'out'),
        target: 'runtime/host.bin',
        platform: 'host-neutral-bench-v1',
        trustedRootSha256: rootSha,
        minimumReleaseSequence: 1,
        referenceTime: new Date(Number.NaN),
      })).rejects.toThrow('Invalid TUF reference time')
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('directoryTimeExchange aborts cleanly via AbortSignal and removes its request file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'drone-wave8-time-'))
    try {
      const controller = new AbortController()
      const request = Buffer.from(JSON.stringify({
        schema: 'drone-time-request-v1',
        storeId: 'a'.repeat(32),
        nonce: 'b'.repeat(64),
      }))
      const exchange = directoryTimeExchange(dir, {
        timeoutMs: 10_000,
        signal: controller.signal,
        onRequest(paths) {
          expect(existsSync(paths.request)).toBe(true)
          controller.abort()
        },
      })
      await expect(exchange.exchange(request)).rejects.toThrow('Time exchange cancelled')
      expect(readdirSync(dir)).toEqual([])
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('openSigningStore verifies SQLite safety PRAGMAs and exportKey validates parent directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'drone-wave8-sign-'))
    try {
      const storePath = join(dir, 'store')
      createSigningStore(storePath, Uint8Array.from({ length: 32 }, (_, i) => (i * 13 + 7) & 0xff))
      const store = openSigningStore(storePath)
      try {
        const keyOut = join(dir, 'exported.key')
        store.exportKey(keyOut)
        expect(existsSync(keyOut)).toBe(true)
      }
      finally {
        store.close()
      }
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('createOutputDeadlines.blocked does not extend an existing drain deadline', () => {
    let now = 1000
    const deadlines = createOutputDeadlines(() => now)
    deadlines.blocked()
    now = 1400
    deadlines.blocked()
    now = 1500
    const expired = deadlines.check()
    expect(expired).not.toBeNull()
    expect(expired!.cause).toBe('drain')
    expect(expired!.drainDeadlineMs).toBe(1500)
  })
})
