import { describe, expect, test } from 'bun:test'
import { cameraRequest, CameraRequestError } from '../../resources/functions/drone/camera/client'
import { openPatrolReview } from '../../resources/functions/drone/navigation/review/client'
import { openIncidentWorkspace } from '../../resources/functions/drone/public-safety/workspace/client'
import { escapeXml, isValidBearerToken, readBoundedBytes } from '../../resources/functions/drone/shared/browser-files'
import { loadX500CompletedSteps, saveX500CompletedSteps } from '../../resources/functions/drone/x500/checklist-storage'

describe('Chunk 9 UI client hardening regressions', () => {
  test('openPatrolReview aborts hung requests via requestTimeoutMs so views never wedge', async () => {
    const client = openPatrolReview({
      requestTimeoutMs: 40,
      refreshMs: 60_000,
      request: (_path, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('aborted')))
      }),
    })
    try {
      await client.connect('alpha', 'tok-1234567890')
      expect(client.get().status).toBe('stale')
      expect(client.get().busy).toBe(false)
    }
    finally { client.close() }
  })

  test('openIncidentWorkspace aborts hung workspace fetches via requestTimeoutMs', async () => {
    let onConnected: (() => void) | undefined
    const client = openIncidentWorkspace({
      requestTimeoutMs: 40,
      refreshMs: 60_000,
      stream: (opts) => {
        onConnected = opts.onConnected
        return { close() {} }
      },
      request: (_path, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('aborted')))
      }),
    })
    try {
      client.connect('incident-1', 'tok-1234567890')
      onConnected?.()
      await Bun.sleep(90)
      expect(client.get().status).toBe('reconnecting')
      expect(client.get().busy).toBe(false)
    }
    finally { client.close() }
  })

  test('CameraRequestError exposes status and checklist storage sanitizes and deduplicates step IDs', () => {
    const err = new CameraRequestError('Unauthorized', 401)
    expect(err.status).toBe(401)
    expect(err.message).toBe('Unauthorized')

    // Missing localStorage fails closed without throwing.
    const previousDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    try {
      Object.defineProperty(globalThis, 'localStorage', { value: undefined, configurable: true, writable: true })
      saveX500CompletedSteps(['pi-os'])
      expect(loadX500CompletedSteps()).toEqual([])

      // With an in-memory localStorage stub, invalid IDs are dropped and valid IDs are deduplicated.
      const store = new Map<string, string>()
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        writable: true,
        value: {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, value: string) => { store.set(key, value) },
          removeItem: (key: string) => { store.delete(key) },
        },
      })
      saveX500CompletedSteps(['pi-os', '../bad', 'doctor', 'pi-os', 'bad space', 'x'.repeat(100)])
      expect(loadX500CompletedSteps()).toEqual(['pi-os', 'doctor'])

      // Corrupted JSON or non-array payloads degrade cleanly to [].
      store.set('drone:x500:completed-steps:v1', '{not-json')
      expect(loadX500CompletedSteps()).toEqual([])
      store.set('drone:x500:completed-steps:v1', JSON.stringify({ not: 'an-array' }))
      expect(loadX500CompletedSteps()).toEqual([])
    }
    finally {
      if (previousDescriptor) Object.defineProperty(globalThis, 'localStorage', previousDescriptor)
      else delete (globalThis as Record<string, unknown>).localStorage
    }
  })

  test('shared browser file helpers validate bearer tokens, escape XML, and bound post-read bytes', async () => {
    expect(isValidBearerToken('valid-token_123.abc')).toBe(true)
    expect(isValidBearerToken('')).toBe(false)
    expect(isValidBearerToken('has space')).toBe(false)
    expect(isValidBearerToken('bad\nheader')).toBe(false)
    expect(isValidBearerToken('non-ascii-é')).toBe(false)
    expect(isValidBearerToken('x'.repeat(4097))).toBe(false)

    expect(escapeXml('<tag attr="a\'b">&</tag>')).toBe('&lt;tag attr=&quot;a&#39;b&quot;&gt;&amp;&lt;/tag&gt;')

    const spoofed = {
      size: 4,
      slice(start: number, end: number) {
        // The read itself stays bounded, whatever size the file claims.
        expect([start, end]).toEqual([0, 9])
        return { arrayBuffer: async () => new Uint8Array(end - start).buffer }
      },
    } as unknown as File
    await expect(readBoundedBytes(spoofed, 8, 'Test file')).rejects.toThrow('Test file exceeds 8 byte limit.')
    await expect(cameraRequest('bad token\n')).rejects.toThrow('Enter a valid operator token.')
  })
})
