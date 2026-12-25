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

function privateResponse(response: Response): Response {
  const headers = new Headers(response.headers)
  for (const [key, value] of Object.entries(privateHeaders)) headers.set(key, value)
  const deadline = managedDownloadDeadline(response)
  // The final application clone follows awaited middleware for binary and JSON Actions.
  if (deadline !== undefined && (!Number.isFinite(deadline) || Date.now() >= deadline)) {
    void response.body?.cancel().catch(() => {})
    return failure(new PublicSafetyAccessError(404, 'Incident is unavailable'))
  }
  const result = new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  if (deadline !== undefined && (!Number.isFinite(deadline) || Date.now() >= deadline)) {
    void result.body?.cancel().catch(() => {})
    return failure(new PublicSafetyAccessError(404, 'Incident is unavailable'))
  }
  return deadline === undefined ? result : associateManagedDownload(result, deadline)
}
export function failure(error: unknown): Response {
  if (error instanceof PublicSafetyAccessError || error instanceof RequestBodyError) return Response.json({ error: error.message }, { status: error.status, headers: privateHeaders })
  return Response.json({ error: 'Incident request failed' }, { status: 500, headers: privateHeaders })
}
/** Wrap native auth and CSRF as well as Actions, without exposing framework diagnostics. */
export async function incidentHttpBoundary(request: Request, next: () => Promise<Response | null> | Response | null) {
  const normalized = normalizeRequestPath(new URL(request.url).pathname)
  const path = normalized?.toLowerCase()
  if (!path || path !== '/api/public-safety/incidents' && !path.startsWith('/api/public-safety/incidents/')) return next()
  let result: Response | null
  try { result = await next() }
  catch (error) { result = await createMiddlewareErrorResponse(error instanceof Error ? error : new Error('Incident request failed'), request) }
  if (!result) return result
  if (result.status >= 400) {
    void result.body?.cancel().catch(() => {})
    const errorHeaders: Record<string, string> = { ...privateHeaders }
    const allow = result.headers.get('allow')
    const retryAfter = result.headers.get('retry-after')
    if (allow) errorHeaders.Allow = allow
    if (retryAfter) errorHeaders['Retry-After'] = retryAfter
    return Response.json({ error: result.status === 401 ? 'A valid incident access token is required' : result.status === 403 ? 'This incident action is not permitted' : result.status === 404 ? 'Incident is unavailable' : result.status === 405 ? 'Incident method is not allowed' : result.status === 409 ? 'Incident state conflicts with this request' : result.status === 413 ? 'Request body is too large' : result.status === 415 ? 'Content-Type must be application/json' : result.status === 422 ? 'Invalid incident request' : result.status === 429 ? 'Too many incident requests' : result.status === 503 ? 'Incident service is temporarily unavailable' : result.status === 400 ? 'Invalid incident JSON' : 'Incident request failed' }, { status: result.status, headers: errorHeaders })
  }
  if (result.status >= 300) {
    void result.body?.cancel().catch(() => {})
    return Response.json({ error: 'A valid incident access token is required' }, { status: 401, headers: privateHeaders })
  }
  return privateResponse(result)
}
export async function execute(work: () => Promise<unknown>, status = 200): Promise<Response> {
  try {
    const value = await work()
    assertIncidentDeadline(value)
    const result = associateIncidentDeadline(Response.json(value, { status, headers: privateHeaders }), incidentDeadline(value))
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
