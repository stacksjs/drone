import { isValidBearerToken, withTimeoutSignal } from '../shared/browser-files'
import type { CameraSnapshot } from './types'

export class CameraRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'CameraRequestError'
  }
}

export async function cameraRequest(token: string, command?: Record<string, unknown>, signal?: AbortSignal): Promise<CameraSnapshot> {
  if (!isValidBearerToken(token)) throw new CameraRequestError('Enter a valid operator token.', 401)
  const { signal: combined, cleanup } = withTimeoutSignal(signal, 10000)
  let response: Response
  let text: string
  try {
    response = await fetch(command ? '/api/camera/command' : '/api/camera/state', {
      method: command ? 'POST' : 'GET', credentials: 'omit', cache: 'no-store', signal: combined,
      headers: { Authorization: `Bearer ${token}`, ...(command ? { 'Content-Type': 'application/json' } : {}) },
      ...(command ? { body: JSON.stringify(command) } : {}),
    })
    text = await response.text()
  }
  finally { cleanup() }
  let payload: Record<string, unknown> | null = null
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>
  }
  catch { /* Non-JSON proxy or server error body handled below. */ }
  if (!response.ok) throw new CameraRequestError(typeof payload?.error === 'string' ? payload.error : `Camera request failed (${response.status})`, response.status)
  if (!payload) throw new Error('Invalid camera response')
  return payload as unknown as CameraSnapshot
}
