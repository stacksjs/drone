import { env } from '@stacksjs/env'
import { createMiddlewareErrorResponse, normalizeRequestPath, readJsonBody, RequestBodyError } from '@stacksjs/router'
import { PublicSafetyAccessError } from './errors'
import { strictCanonicalInteger, strictIncidentQuery } from './query'
import { associateManagedDownload, managedDownloadDeadline } from '../managed/download-deadline'
import { assertIncidentDeadline, associateIncidentDeadline, incidentDeadline } from './deadline'
import { authorizePublicSafetyCreate, authorizePublicSafetyIncident, changePublicSafetyMembership, closePublicSafetyIncident, createPublicSafetyIncident, readPublicSafetyAudit, readPublicSafetyIncident } from './service'

export const privateHeaders = { 'Cache-Control': 'private, no-store', 'Cross-Origin-Resource-Policy': 'same-origin', 'Vary': 'Authorization, Cookie', 'X-Content-Type-Options': 'nosniff' }
export interface WireRequest { url: string, method: string, headers: Headers, body?: ReadableStream<Uint8Array> | null }
export type IncidentRequest = WireRequest & { getParam: (name: string) => string | undefined }
export function readBody(request: WireRequest, limit: number) {
  return readJsonBody(new Request(request.url, { method: request.method, headers: request.headers, body: request.body ?? null }), limit, { rejectDuplicateKeys: true })
}

function privateResponse(request: Request, response: Response): Response {
  const headers = new Headers(response.headers)
  for (const [key, value] of Object.entries(privateHeaders)) headers.set(key, value)
  const deadline = managedDownloadDeadline(response)
  // The final application clone follows awaited middleware for binary and JSON Actions.
  if (deadline !== undefined && (!Number.isFinite(deadline) || Date.now() >= deadline)) {
    void response.body?.cancel().catch(() => {})
    return boundaryErrorResponse(request, 'Incident is unavailable', 404, privateHeaders)
  }
  const result = new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  if (deadline !== undefined && (!Number.isFinite(deadline) || Date.now() >= deadline)) {
    void result.body?.cancel().catch(() => {})
    return boundaryErrorResponse(request, 'Incident is unavailable', 404, privateHeaders)
  }
  return deadline === undefined ? result : associateManagedDownload(result, deadline)
}
export function isDatabaseBusy(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code = 'code' in error ? String((error as { code?: unknown }).code ?? '') : ''
  const message = error instanceof Error ? error.message : ''
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked/i.test(`${code} ${message}`)
}

export function failure(error: unknown): Response {
  if (error instanceof PublicSafetyAccessError || error instanceof RequestBodyError) {
    const responseHeaders = error.status === 401 ? { ...privateHeaders, 'WWW-Authenticate': 'Bearer' } : privateHeaders
    return Response.json({ error: error.message }, { status: error.status, headers: responseHeaders })
  }
  if (isDatabaseBusy(error)) return Response.json({ error: 'Incident service is temporarily unavailable' }, { status: 503, headers: privateHeaders })
  return Response.json({ error: 'Incident request failed' }, { status: 500, headers: privateHeaders })
}
function apiPrefix(): string {
  const raw = typeof env.API_PREFIX === 'string' ? env.API_PREFIX.trim().replace(/^\/+|\/+$/g, '') : ''
  return raw ? `/${raw.toLowerCase()}` : '/api'
}

function boundaryErrorResponse(request: Request, message: string, status: number, headers: HeadersInit): Response {
  if (request.method.toUpperCase() === 'HEAD') {
    const out = new Headers(headers)
    if (!out.has('Content-Type')) out.set('Content-Type', 'application/json; charset=utf-8')
    return new Response(null, { status, headers: out })
  }
  return Response.json({ error: message }, { status, headers })
}

/** Wrap native auth and CSRF as well as Actions, without exposing framework diagnostics. */
export async function incidentHttpBoundary(request: Request, next: () => Promise<Response | null> | Response | null) {
  let pathname: string
  try { pathname = new URL(request.url).pathname }
  catch { return boundaryErrorResponse(request, 'Invalid incident request', 400, privateHeaders) }
  const normalized = normalizeRequestPath(pathname)
  const path = normalized?.toLowerCase()
  const base = `${apiPrefix()}/public-safety/incidents`
  if (!path || path !== base && !path.startsWith(`${base}/`)) return next()
  let result: Response | null
  try { result = await next() }
  catch (error) {
    if (isDatabaseBusy(error)) return boundaryErrorResponse(request, 'Incident service is temporarily unavailable', 503, privateHeaders)
    result = await createMiddlewareErrorResponse(error instanceof Error ? error : new Error('Incident request failed'), request)
  }
  if (!result) return result
  if (result.status >= 400) {
    void result.body?.cancel().catch(() => {})
    const errorHeaders = new Headers(privateHeaders)
    const allow = result.headers.get('allow')
    const retryAfter = result.headers.get('retry-after')
    const wwwAuth = result.headers.get('www-authenticate')
    if (allow) errorHeaders.set('Allow', allow)
    if (retryAfter) errorHeaders.set('Retry-After', retryAfter)
    if (result.status === 401) {
      errorHeaders.set('WWW-Authenticate', wwwAuth ?? 'Bearer')
      const cookies = typeof result.headers.getSetCookie === 'function' ? result.headers.getSetCookie() : []
      for (const cookie of cookies) {
        if (/Max-Age=0|Expires=Thu,\s*01 Jan 1970/i.test(cookie)) errorHeaders.append('Set-Cookie', cookie)
      }
    }
    const message = result.status === 401 ? 'A valid incident access token is required' : result.status === 403 ? 'This incident action is not permitted' : result.status === 404 ? 'Incident is unavailable' : result.status === 405 ? 'Incident method is not allowed' : result.status === 409 ? 'Incident state conflicts with this request' : result.status === 413 ? 'Request body is too large' : result.status === 415 ? 'Content-Type must be application/json' : result.status === 422 ? 'Invalid incident request' : result.status === 429 ? 'Too many incident requests' : result.status === 503 ? 'Incident service is temporarily unavailable' : result.status === 400 ? 'Invalid incident JSON' : 'Incident request failed'
    return boundaryErrorResponse(request, message, result.status, errorHeaders)
  }
  if ([301, 302, 303, 307, 308].includes(result.status)) {
    void result.body?.cancel().catch(() => {})
    return boundaryErrorResponse(request, 'A valid incident access token is required', 401, { ...privateHeaders, 'WWW-Authenticate': 'Bearer' })
  }
  return privateResponse(request, result)
}
export async function execute<T>(work: () => Promise<T>, status: number | ((value: T) => number) = 200): Promise<Response> {
  try {
    const value = await work()
    assertIncidentDeadline(value)
    const code = typeof status === 'function' ? status(value) : status
    const result = associateIncidentDeadline(Response.json(value, { status: code, headers: privateHeaders }), incidentDeadline(value))
    assertIncidentDeadline(result)
    return result
  }
  catch (error) { return failure(error) }
}
export function createIncidentHttp(request: WireRequest) {
  return execute(async () => { await authorizePublicSafetyCreate(); strictIncidentQuery(request.url, [], 'Invalid incident query'); return createPublicSafetyIncident(await readBody(request, 256 * 1024)) }, 201)
}
export function readIncidentHttp(request: IncidentRequest) {
  return execute(async () => { const key = request.getParam('incident') ?? ''; await authorizePublicSafetyIncident(key, 'view'); strictIncidentQuery(request.url, [], 'Invalid incident query'); return readPublicSafetyIncident(key) })
}
export function changeIncidentMembershipHttp(request: IncidentRequest) {
  return execute(async () => { const key = request.getParam('incident') ?? ''; await authorizePublicSafetyIncident(key, 'manage-members'); strictIncidentQuery(request.url, [], 'Invalid incident query'); return changePublicSafetyMembership(key, await readBody(request, 8 * 1024)) })
}
export function closeIncidentHttp(request: IncidentRequest) {
  return execute(async () => { const key = request.getParam('incident') ?? ''; await authorizePublicSafetyIncident(key, 'close'); strictIncidentQuery(request.url, [], 'Invalid incident query'); return closePublicSafetyIncident(key, await readBody(request, 8 * 1024)) })
}
export function auditIncidentHttp(request: IncidentRequest) {
  return execute(async () => {
    const key = request.getParam('incident') ?? ''
    await authorizePublicSafetyIncident(key, 'audit')
    const params = strictIncidentQuery(request.url, ['after', 'limit'], 'Invalid audit pagination')
    const afterSequence = strictCanonicalInteger(params.after, { name: 'after', fallback: 0, min: 0, max: 2147483647 }, 'Invalid audit pagination')
    const limit = strictCanonicalInteger(params.limit, { name: 'limit', fallback: 100, min: 1, max: 100 }, 'Invalid audit pagination')
    return readPublicSafetyAudit(key, { afterSequence, limit })
  })
}
