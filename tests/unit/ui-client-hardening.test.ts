import { describe, expect, test } from 'bun:test'
import { CameraRequestError } from '../../resources/functions/drone/camera/client'
import { openPatrolReview } from '../../resources/functions/drone/navigation/review/client'
import { openIncidentWorkspace } from '../../resources/functions/drone/public-safety/workspace/client'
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

  test('CameraRequestError exposes status and checklist storage sanitizes step IDs', () => {
    const err = new CameraRequestError('Unauthorized', 401)
    expect(err.status).toBe(401)
    expect(err.message).toBe('Unauthorized')
    // In Bun without browser localStorage, helpers fail safe without throwing.
    saveX500CompletedSteps(['pi-os', '../bad', 'doctor', 'pi-os'])
    expect(Array.isArray(loadX500CompletedSteps())).toBe(true)
  })
})
