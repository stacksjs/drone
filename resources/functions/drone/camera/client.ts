import { isValidBearerToken, withTimeoutSignal } from '../shared/browser-files'
import type { CameraSnapshot } from './types'

export class CameraRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'CameraRequestError'
  }
}

function isCameraSnapshot(value: Record<string, unknown>): boolean {
  const sources = ['stopped', 'replay', 'imx500']
  const statuses = ['stopped', 'starting', 'running', 'error']
  const states = ['idle', 'tracking', 'lost']
  const tracking = value.tracking
  if (typeof value.source !== 'string' || !sources.includes(value.source)
    || typeof value.status !== 'string' || !statuses.includes(value.status)
    || value.physicalFlightEnabled !== false) return false
  if (value.sessionId !== null && typeof value.sessionId !== 'string') return false
  if (value.error !== null && typeof value.error !== 'string') return false
  if (value.image !== null && (typeof value.image !== 'string' || !value.image.startsWith('data:image/jpeg;base64,/9j/'))) return false
  if (!tracking || typeof tracking !== 'object' || Array.isArray(tracking)) return false
  const t = tracking as Record<string, unknown>
  return typeof t.state === 'string' && states.includes(t.state) && typeof t.reason === 'string' && Array.isArray(t.candidates) && typeof t.confirmed === 'boolean'
}

export async function cameraRequest(token: string, command?: Record<string, unknown>, signal?: AbortSignal): Promise<CameraSnapshot> {
  if (!isValidBearerToken(token)) throw new CameraRequestError('Enter a valid operator token.', 401)
  const { signal: combined, cleanup } = withTimeoutSignal(signal, 10000)
  let response: Response
  let text: string
  try {
    response = await fetch(command ? '/api/camera/command' : '/api/camera/state', {
      method: command ? 'POST' : 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error', mode: 'same-origin', signal: combined,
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
  if (!payload || !isCameraSnapshot(payload)) throw new Error('Invalid camera response')
  return payload as unknown as CameraSnapshot
}
