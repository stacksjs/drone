import { createHash, timingSafeEqual } from 'node:crypto'
import { readJsonBody, RequestBodyError } from '@stacksjs/router'
import { CameraCommandError, cameraSession } from './session'

const headers = { 'Cache-Control': 'private, no-store', 'Cross-Origin-Resource-Policy': 'same-origin', 'Vary': 'Authorization', 'X-Content-Type-Options': 'nosniff' }
interface CameraRequest { url?: string, headers: Headers, body?: ReadableStream<Uint8Array> | null }

function rejectQuery(url?: string): Response | undefined {
  if (typeof url === 'string' && (url.split('#')[0] ?? '').includes('?')) {
    return Response.json({ error: 'Unexpected query parameters' }, { status: 422, headers })
  }
}

const bodyErrorMessages: Record<number, string> = {
  400: 'Invalid camera JSON',
  413: 'Camera request body is too large',
  415: 'Content-Type must be application/json',
  422: 'Invalid camera command',
}

function hasExactKeys(body: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(body)
  return actual.length === keys.length && keys.every(key => Object.hasOwn(body, key))
}

/** Stateless bearer authorization. No cookies, ambient development bypass or query-string tokens. */
export function authorizeCamera(request: Pick<CameraRequest, 'headers'>, secret = process.env.DRONE_CAMERA_TOKEN): Response | undefined {
  if (!secret || !/^[\x21-\x7E]{32,}$/.test(secret)) return Response.json({ error: 'Camera operator authorization is not configured on the server' }, { status: 503, headers })
  const supplied = request.headers.get('authorization') ?? ''
  if (supplied.length > 4096) {
    return Response.json({ error: 'Camera operator authorization required' }, { status: 401, headers: { ...headers, 'WWW-Authenticate': 'Bearer' } })
  }
  const match = /^Bearer ([\x21-\x7E]+)$/.exec(supplied)
  const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest()
  if (!match || !timingSafeEqual(digest(match[1]!), digest(secret)))
    return Response.json({ error: 'Camera operator authorization required' }, { status: 401, headers: { ...headers, 'WWW-Authenticate': 'Bearer' } })
}

export function cameraState(request: Pick<CameraRequest, 'url' | 'headers'>): Response {
  return authorizeCamera(request) ?? rejectQuery(request.url) ?? Response.json(cameraSession().snapshot(), { headers })
}

export function applyCameraCommand(input: unknown, session = cameraSession()): CameraCommandResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CameraCommandError('Invalid camera command')
  const proto = Object.getPrototypeOf(input)
  if (proto !== Object.prototype && proto !== null) throw new CameraCommandError('Invalid camera command')
  const body = input as Record<string, unknown>
  if (body.command === 'start' && hasExactKeys(body, ['command', 'source']) && (body.source === 'replay' || body.source === 'imx500')) return session.start(body.source)
  if (body.command === 'stop' && hasExactKeys(body, ['command'])) return session.stop()
  if (body.command === 'clear' && hasExactKeys(body, ['command'])) return session.clear()
  if (body.command === 'select' && hasExactKeys(body, ['command', 'candidateId', 'sequence', 'sessionId'])
    && typeof body.candidateId === 'string' && body.candidateId.length > 0 && body.candidateId.length <= 64
    && typeof body.sequence === 'number' && Number.isSafeInteger(body.sequence) && body.sequence > 0
    && typeof body.sessionId === 'string' && body.sessionId.length > 0 && body.sessionId.length <= 64)
    return session.select(body.candidateId, body.sequence, body.sessionId)
  if (body.command === 'inject' && hasExactKeys(body, ['command', 'fault']) && (body.fault === 'none' || body.fault === 'loss' || body.fault === 'ambiguity')) return session.inject(body.fault)
  throw new CameraCommandError('Unsupported camera command')
}
type CameraCommandResult = ReturnType<ReturnType<typeof cameraSession>['snapshot']>

export async function cameraCommand(request: CameraRequest): Promise<Response> {
  const denied = authorizeCamera(request) ?? rejectQuery(request.url)
  if (denied) return denied
  try {
    const wireRequest = new Request('http://camera.internal/command', { method: 'POST', headers: request.headers, body: request.body ?? null })
    const body = await readJsonBody(wireRequest, 2048, { rejectDuplicateKeys: true })
    return Response.json(applyCameraCommand(body), { headers })
  }
  catch (error) {
    if (error instanceof RequestBodyError) {
      const status = error.status
      return Response.json({ error: bodyErrorMessages[status] ?? 'Invalid camera request' }, { status, headers })
    }
    if (error instanceof CameraCommandError) return Response.json({ error: error.message.slice(0, 160) }, { status: 422, headers })
    return Response.json({ error: 'Camera command failed' }, { status: 500, headers })
  }
}
