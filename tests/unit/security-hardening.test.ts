import { describe, expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cameraState } from '../../resources/functions/drone/camera/http'
import { incidentHttpBoundary, privateHeaders } from '../../resources/functions/drone/public-safety/access/http'
import { regularFile } from '../../resources/functions/drone/updates/files'
import { validateMetadata } from '../../resources/functions/drone/updates/metadata'

describe('Chunk 5 security hardening regressions', () => {
  test('private HTTP headers include Cross-Origin-Resource-Policy: same-origin and incidentHttpBoundary blocks 3xx redirects', async () => {
    expect(privateHeaders['Cross-Origin-Resource-Policy']).toBe('same-origin')
    const camRes = cameraState({ headers: new Headers() })
    expect(camRes.headers.get('cross-origin-resource-policy')).toBe('same-origin')

    const req = new Request('http://drone.localhost/api/public-safety/incidents/inc-1')
    const redirected = await incidentHttpBoundary(req, () => new Response(null, { status: 302, headers: { Location: '/login' } }))
    expect(redirected?.status).toBe(401)
    expect(redirected?.headers.get('cross-origin-resource-policy')).toBe('same-origin')
  })

  test('regularFile enforces ownerOnly on fstatSync without TOCTOU', () => {
    const dir = mkdtempSync(join(tmpdir(), 'drone-owner-only-'))
    try {
      const file = join(dir, 'secret.key')
      writeFileSync(file, 'secret-bytes', { mode: 0o644 })
      chmodSync(file, 0o644)
      expect(() => regularFile(file, 64, { ownerOnly: true })).toThrow('owned and readable only')
      chmodSync(file, 0o600)
      expect(regularFile(file, 64, { ownerOnly: true }).toString('utf8')).toBe('secret-bytes')
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('validateMetadata rejects duplicate JSON keys in TUF metadata', () => {
    const duplicateJson = Buffer.from('{"signed":{"version":1,"version":2,"expires":"2030-01-01T00:00:00Z"}}')
    expect(() => validateMetadata(duplicateJson)).toThrow()
  })
})
