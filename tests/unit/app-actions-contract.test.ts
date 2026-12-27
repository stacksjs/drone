import { describe, expect, test } from 'bun:test'
import { resetX500ReadinessCache } from '../../resources/functions/drone/x500/http'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const repoRoot = resolve(import.meta.dir, '../..')
const actionsDir = join(repoRoot, 'app/Actions')
const actionFiles = readdirSync(actionsDir).filter(file => file.endsWith('.ts')).sort()

const validMethods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])

function invokeAction<T>(action: { handle: unknown }, request?: Request): Promise<T> {
  return Promise.resolve((action.handle as (req?: Request) => T | Promise<T>)(request))
}

describe('app/Actions contract and safety boundaries', () => {
  test('every Action file exports a valid Stacks Action with method and handle and is mounted in routes/api.ts', async () => {
    expect(actionFiles.length).toBeGreaterThanOrEqual(50)
    const routesSource = readFileSync(join(repoRoot, 'routes/api.ts'), 'utf8')
    const names = new Set<string>()

    for (const file of actionFiles) {
      const moduleName = file.replace(/\.ts$/, '')
      expect(routesSource, `${moduleName} must be referenced in routes/api.ts`).toContain(moduleName)
      const mod = await import(join(actionsDir, file))
      const action = mod.default
      expect(action, `${file} must have a default export`).toBeDefined()
      expect(typeof action.name, `${file} action.name`).toBe('string')
      expect(action.name.trim().length, `${file} action.name non-empty`).toBeGreaterThan(0)
      expect(names.has(action.name), `duplicate action name: ${action.name}`).toBe(false)
      names.add(action.name)
      const method = typeof action.method === 'string' ? action.method.toUpperCase() : ''
      expect(validMethods.has(method), `${file} invalid HTTP method: ${String(action.method)}`).toBe(true)
      expect(typeof action.handle, `${file} action.handle must be a function`).toBe('function')
    }
  })

  test('DroneStatus reports receive-only capabilities and LOCAL_NED frame', async () => {
    const { default: DroneStatus } = await import('../../app/Actions/DroneStatus')
    const response = await invokeAction<Response>(DroneStatus)
    expect(response.status).toBe(200)
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(response.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin')
    expect(response.headers.get('Cache-Control')).toContain('max-age')
    const result = await response.json() as Record<string, unknown>
    expect(result).toMatchObject({
      physicalFlightEnabled: false,
      coordinateFrame: 'LOCAL_NED',
      cameraTracking: 'image-space',
      adapters: ['simulation', 'sitl', 'telemetry-only'],
    })
  })

  test('CameraState and CameraCommand fail closed without valid bearer token', async () => {
    const { default: CameraState } = await import('../../app/Actions/CameraState')
    const { default: CameraCommand } = await import('../../app/Actions/CameraCommand')
    const previous = process.env.DRONE_CAMERA_TOKEN
    try {
      delete process.env.DRONE_CAMERA_TOKEN
      const unconfiguredState = await invokeAction<Response>(CameraState, new Request('http://localhost/api/camera/state'))
      expect(unconfiguredState.status).toBe(503)
      expect(unconfiguredState.headers.get('Vary')).toContain('Authorization')

      process.env.DRONE_CAMERA_TOKEN = 'action-contract-camera-secret-token-value-1234567890'
      const unauthorizedState = await invokeAction<Response>(CameraState, new Request('http://localhost/api/camera/state'))
      expect(unauthorizedState.status).toBe(401)
      expect(unauthorizedState.headers.get('Vary')).toContain('Authorization')

      const unauthorizedCommand = await invokeAction<Response>(CameraCommand, new Request('http://localhost/api/camera/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'stop' }),
      }))
      expect(unauthorizedCommand.status).toBe(401)
    }
    finally {
      resetX500ReadinessCache()
      if (previous === undefined) delete process.env.DRONE_CAMERA_TOKEN
      else process.env.DRONE_CAMERA_TOKEN = previous
    }
  })

  test('X500Readiness enforces bearer auth, rejects query params, and returns sanitized JSON with security headers', async () => {
    const { default: X500Readiness } = await import('../../app/Actions/X500Readiness')
    const previous = process.env.DRONE_CAMERA_TOKEN
    try {
      delete process.env.DRONE_CAMERA_TOKEN
      const unconfigured = await invokeAction<Response>(X500Readiness, new Request('http://localhost/api/x500/readiness'))
      expect(unconfigured.status).toBe(503)
      expect(unconfigured.headers.get('Vary')).toContain('Authorization')

      const token = 'action-contract-readiness-secret-token-value-1234567890'
      process.env.DRONE_CAMERA_TOKEN = token

      // Missing request and unauthenticated loopback / proxied / remote requests must fail closed with 401.
      expect((await invokeAction<Response>(X500Readiness)).status).toBe(401)
      expect((await invokeAction<Response>(X500Readiness, new Request('http://localhost/api/x500/readiness'))).status).toBe(401)
      expect((await invokeAction<Response>(X500Readiness, new Request('http://127.0.0.1/api/x500/readiness', { headers: { 'X-Forwarded-For': '203.0.113.10' } }))).status).toBe(401)
      expect((await invokeAction<Response>(X500Readiness, new Request('http://192.168.1.50/api/x500/readiness'))).status).toBe(401)

      // Unexpected query parameters must be rejected with 422.
      const withQuery = await invokeAction<Response>(X500Readiness, new Request('http://localhost/api/x500/readiness?fresh=1', {
        headers: { Authorization: `Bearer ${token}` },
      }))
      expect(withQuery.status).toBe(422)

      // Authorized request returns 200 with strict security headers and expected schema.
      const response = await invokeAction<Response>(X500Readiness, new Request('http://localhost/api/x500/readiness', {
        headers: { Authorization: `Bearer ${token}` },
      }))
      expect(response.status).toBe(200)
      expect(response.headers.get('Content-Type')).toContain('application/json')
      expect(response.headers.get('Cache-Control')).toBe('private, no-store')
      expect(response.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin')
      expect(response.headers.get('Vary')).toContain('Authorization')
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
      const payload = await response.json() as Record<string, unknown>
      expect(payload).toMatchObject({
        kind: 'x500-readiness-v1',
        physicalFlightEnabled: false,
      })
      expect(['ready', 'review', 'action-required']).toContain(String(payload.overall))
      expect(Object.keys(payload.host as Record<string, unknown>).sort()).toEqual(['arch', 'boardModel', 'bunVersion', 'isPi5', 'kernel', 'platform'])
    }
    finally {
      resetX500ReadinessCache()
      if (previous === undefined) delete process.env.DRONE_CAMERA_TOKEN
      else process.env.DRONE_CAMERA_TOKEN = previous
    }
  })

  test('x500ReadinessAsyncResponse coalesces concurrent probes, honors TTL, and fails closed with 503', async () => {
    const { resetX500ReadinessCache, x500ReadinessAsyncResponse } = await import('../../resources/functions/drone/x500/http')
    const previous = process.env.DRONE_CAMERA_TOKEN
    try {
      const token = 'action-contract-readiness-singleflight-token-1234567890'
      process.env.DRONE_CAMERA_TOKEN = token
      const req = () => new Request('http://localhost/api/x500/readiness', { headers: { Authorization: `Bearer ${token}` } })
      const stubReport = {
        kind: 'x500-doctor-v1' as const,
        overall: 'ready' as const,
        host: { platform: 'linux', arch: 'arm64', kernel: '6.6.0', bunVersion: '1.4.4', isPi5: true, boardModel: 'Raspberry Pi 5' },
        counts: { pass: 1, warn: 0, fail: 0, skip: 0 },
        checks: [{ id: 'env-file', category: 'config' as const, title: 'env', status: 'pass' as const, summary: 'ok' }],
        nextSteps: [],
        usb: {
          kind: 'x500-usb-discovery-v1' as const,
          platform: 'linux',
          supported: true,
          devices: [],
          controllers: [],
          usbUartAdapters: [],
          uniqueController: null,
          ambiguous: false,
          duplicateSerialZero: false,
          modemManagerActive: false,
          dialoutMember: true,
          warnings: [],
        },
        env: {
          path: '.env',
          exists: true,
          worldReadable: false,
          groupReadable: false,
          cameraTokenPresent: true,
          cameraTokenStrong: true,
          cameraTokenValid: true,
          cameraTokenLength: 64,
          appKeyPresent: true,
          missingRecommended: [],
        },
        physicalFlightEnabled: false as const,
      }

      let now = 10_000
      let calls = 0
      let releaseProbe!: () => void
      const firstProbe = () => new Promise<typeof stubReport>((resolve) => {
        calls++
        releaseProbe = () => resolve(stubReport)
      })

      // First call resets cache and starts probe; second concurrent call coalesces onto the same in-flight promise.
      const p1 = x500ReadinessAsyncResponse(req(), { resetCache: true, probe: firstProbe, now: () => now })
      const p2 = x500ReadinessAsyncResponse(req(), { probe: firstProbe, now: () => now })
      expect(calls).toBe(1)
      releaseProbe()
      const [r1, r2] = await Promise.all([p1, p2])
      expect(r1.status).toBe(200)
      expect(r2.status).toBe(200)

      // Within 5000 ms TTL, cached response is returned without re-invoking probe.
      now += 2500
      const r3 = await x500ReadinessAsyncResponse(req(), { probe: async () => { calls++; return stubReport }, now: () => now })
      expect(r3.status).toBe(200)
      expect(calls).toBe(1)

      // Past 5000 ms TTL, probe refreshes; if probe rejects, endpoint returns 503 with security headers.
      now += 6000
      const r4 = await x500ReadinessAsyncResponse(req(), {
        probe: async () => { calls++; throw new Error('probe failed') },
        now: () => now,
      })
      expect(calls).toBe(2)
      expect(r4.status).toBe(503)
      expect(r4.headers.get('Cache-Control')).toBe('private, no-store')
      expect(r4.headers.get('Vary')).toContain('Authorization')
    }
    finally {
      resetX500ReadinessCache()
      if (previous === undefined) delete process.env.DRONE_CAMERA_TOKEN
      else process.env.DRONE_CAMERA_TOKEN = previous
    }
  })
})
