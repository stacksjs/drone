import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runtimeHostBuildProject } from '../../resources/functions/drone/updates/host-runtime'
import { admitSignedRuntime } from '../../resources/functions/drone/updates/manifest'
import { validateMetadata } from '../../resources/functions/drone/updates/metadata'
import { copyProtectedTree } from '../../resources/functions/drone/updates/store-db'

describe('Wave 7 Chunk 9 updates, TUF policy and host-runtime hardening', () => {
  test('validateMetadata rejects TAP 15 succinct_roles and uppercase or colliding delegated role names', () => {
    const withSuccinct = Buffer.from(JSON.stringify({
      signatures: [],
      signed: {
        _type: 'targets',
        spec_version: '1.0.31',
        version: 1,
        expires: '2030-01-01T00:00:00Z',
        targets: {},
        delegations: {
          keys: {},
          succinct_roles: { bit_length: 4, keyids: [], name_prefix: 'bin', threshold: 1 },
        },
      },
    }))
    expect(() => validateMetadata(withSuccinct)).toThrow(/succinct_roles/)

    const uppercaseRole = Buffer.from(JSON.stringify({
      signatures: [],
      signed: {
        _type: 'targets',
        spec_version: '1.0.31',
        version: 1,
        expires: '2030-01-01T00:00:00Z',
        targets: {},
        delegations: {
          keys: {},
          roles: [{ name: 'Targets', keyids: [], threshold: 1, terminating: false, paths: ['*'] }],
        },
      },
    }))
    expect(() => validateMetadata(uppercaseRole)).toThrow(/lowercase/)

    const topLevelCollision = Buffer.from(JSON.stringify({
      signatures: [],
      signed: {
        _type: 'targets',
        spec_version: '1.0.31',
        version: 1,
        expires: '2030-01-01T00:00:00Z',
        targets: {},
        delegations: {
          keys: {},
          roles: [{ name: 'snapshot', keyids: [], threshold: 1, terminating: false, paths: ['*'] }],
        },
      },
    }))
    expect(() => validateMetadata(topLevelCollision)).toThrow(/lowercase/)
  })

  test('admitSignedRuntime enforces exclusive sha256 hash policy for consistent snapshots', () => {
    const policy = {
      target: 'runtime.bin',
      platform: 'host-neutral-bench-v1' as const,
      trustedRootSha256: 'a'.repeat(64),
      minimumReleaseSequence: 1,
    }
    const info = {
      path: 'runtime.bin',
      length: 128,
      hashes: { sha512: 'b'.repeat(128), sha256: 'c'.repeat(64) },
      custom: {
        drone: {
          schema: 'drone-runtime-image-v1',
          platform: 'host-neutral-bench-v1',
          protocolVersion: 1,
          releaseSequence: 1,
          sourceRevision: 'd'.repeat(40),
          profile: 'neutral-bench',
        },
      },
    } as any
    expect(() => admitSignedRuntime(info, policy)).toThrow(/exclusive SHA-256/)
  })

  test('runtimeHostBuildProject rejects sanitized build directory overlap and copyProtectedTree rejects symlinks', () => {
    const root = mkdtempSync(join(tmpdir(), 'w7-updates-'))
    try {
      const sanitized = join(root, 'storage', 'runtime-build', 'host-sanitized')
      mkdirSync(sanitized, { recursive: true, mode: 0o700 })
      expect(() => runtimeHostBuildProject(root, [sanitized])).toThrow(/separate/)

      const src = join(root, 'src')
      const dst = join(root, 'dst')
      mkdirSync(src, { mode: 0o700 })
      writeFileSync(join(src, 'a.txt'), 'ok', { mode: 0o600 })
      symlinkSync(join(src, 'a.txt'), join(src, 'link.txt'))
      expect(() => copyProtectedTree(src, dst)).toThrow(/symbolic link/)
    }
    finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
