import { describe, expect, test } from 'bun:test'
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
      if (previous === undefined) delete process.env.DRONE_CAMERA_TOKEN
      else process.env.DRONE_CAMERA_TOKEN = previous
    }
  })

  test('X500Readiness returns read-only JSON without leaking errors', async () => {
    const { default: X500Readiness } = await import('../../app/Actions/X500Readiness')
    const response = await invokeAction<Response>(X500Readiness)
    expect([200, 503]).toContain(response.status)
    expect(response.headers.get('Content-Type')).toContain('application/json')
    const payload = await response.json() as Record<string, unknown>
    expect(typeof payload).toBe('object')
    expect(payload).not.toBeNull()
  })
})
