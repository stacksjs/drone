import { env } from '@stacksjs/env'
import { createMiddlewareErrorResponse, normalizeRequestPath, readJsonBody, RequestBodyError } from '@stacksjs/router'
import { PatrolReviewError, routeDue, isPatrolDatabaseBusy } from './contract'
import { authorizePatrol } from './policy'
import { createPatrolReviewSchedule, readPatrolReviewSchedule, decidePatrolReview, consumePatrolReview } from './service'

const headers = { 'Cache-Control': 'private, no-store', 'Cross-Origin-Resource-Policy': 'same-origin', Vary: 'Authorization, Cookie', 'X-Content-Type-Options': 'nosniff', 'Content-Type': 'application/json; charset=utf-8' }
const messages: Record<number, string> = { 401: 'A valid patrol access token is required', 403: 'This patrol action is not permitted', 404: 'Patrol review is unavailable', 405: 'Patrol method is not allowed', 409: 'Patrol review conflicts with this request', 413: 'Request body is too large', 415: 'Content-Type must be application/json', 400: 'Invalid patrol JSON', 422: 'Invalid patrol request', 429: 'Too many patrol requests', 503: 'Patrol review is temporarily unavailable', 500: 'Patrol request failed' }
const failure = (status: number, extraHeaders?: Headers | Record<string, string>, head = false) => {
  const out = new Headers(headers)
  if (extraHeaders instanceof Headers) {
    extraHeaders.forEach((value, key) => {
      if (key.toLowerCase() === 'set-cookie') out.append(key, value)
      else out.set(key, value)
    })
  }
  else if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) out.set(key, value)
  }
  if (status === 401 && !out.has('WWW-Authenticate')) out.set('WWW-Authenticate', 'Bearer')
  const code = messages[status] ? status : 500
  return new Response(head ? null : `${JSON.stringify({ error: messages[status] ?? messages[500] })}\n`, { status: code, headers: out })
}
function patrolApiPrefix(): string {
  const raw = typeof env.API_PREFIX === 'string' ? env.API_PREFIX.trim().replace(/^\/+|\/+$/g, '') : ''
  return raw ? `/${raw.toLowerCase()}` : '/api'
}
type WireRequest = { url: string, method: string, headers: Headers, body?: ReadableStream<Uint8Array> | null, getParam: (name: string) => string | undefined }
export async function patrolHttpBoundary(request: Request, next: () => Response | null | Promise<Response | null>) {
  let pathname: string
  try { pathname = new URL(request.url).pathname }
  catch { return failure(400, undefined, request.method.toUpperCase() === 'HEAD') }
  const normalized = normalizeRequestPath(pathname)
  const path = normalized?.toLowerCase()
  const base = `${patrolApiPrefix()}/patrol/reviews`
  if (!path || path !== base && !path.startsWith(`${base}/`)) return next()
  const isHead = request.method.toUpperCase() === 'HEAD'
  let result: Response | null
  try { result = await next() }
  catch (error) {
    if (error instanceof PatrolReviewError || error instanceof RequestBodyError) return failure(error.status, undefined, isHead)
    if (isPatrolDatabaseBusy(error)) return failure(503, undefined, isHead)
    result = await createMiddlewareErrorResponse(error instanceof Error ? error : new Error('Patrol request failed'), request)
  }
  if (!result) return result
  if (result.status >= 400) {
    void result.body?.cancel().catch(() => {})
    const extra = new Headers()
    const allow = result.headers.get('allow')
    const retryAfter = result.headers.get('retry-after')
    const wwwAuth = result.headers.get('www-authenticate')
    if (allow) extra.set('Allow', allow)
    if (retryAfter) extra.set('Retry-After', retryAfter)
    if (result.status === 401) {
      if (wwwAuth) extra.set('WWW-Authenticate', wwwAuth)
      const cookies = typeof result.headers.getSetCookie === 'function' ? result.headers.getSetCookie() : []
      for (const cookie of cookies) {
        if (/Max-Age=0|Expires=Thu,\s*01 Jan 1970/i.test(cookie)) extra.append('Set-Cookie', cookie)
      }
    }
    return failure(result.status, extra, isHead)
  }
  if ([301, 302, 303, 307, 308].includes(result.status)) { void result.body?.cancel().catch(() => {}); return failure(401, undefined, isHead) }
  const outputHeaders = new Headers(result.headers)
  for (const [key, value] of Object.entries(headers)) outputHeaders.set(key, value)
  return new Response(result.body, { status: result.status, headers: outputHeaders })
}
async function execute(work: () => Promise<unknown>, created = false) {
  try {
    const value = await work()
    const replayed = !!value && typeof value === 'object' && 'replayed' in value && value.replayed === true
    return new Response(`${JSON.stringify(value)}\n`, { status: created && !replayed ? 201 : 200, headers })
  }
  catch (error) { return failure(error instanceof PatrolReviewError || error instanceof RequestBodyError ? error.status : isPatrolDatabaseBusy(error) ? 503 : 500) }
}
function rejectQuery(url: string): void {
  const raw = url.split('#')[0] ?? ''
  if (raw.includes('?')) throw new PatrolReviewError(422)
}
export function createPatrolReviewHttp(request: WireRequest) {
  return execute(async () => {
    const principal = await authorizePatrol('create')
    rejectQuery(request.url)
    const body = await readJsonBody(new Request(request.url, { method: request.method, headers: request.headers, body: request.body ?? null }), 8192, { rejectDuplicateKeys: true })
    return createPatrolReviewSchedule(body, principal)
  }, true)
}
export function readPatrolReviewHttp(request: WireRequest) {
  return execute(async () => {
    const principal = await authorizePatrol('read')
    rejectQuery(request.url)
    return readPatrolReviewSchedule(request.getParam('schedule') ?? '', principal)
  })
}

export function decidePatrolReviewHttp(request: WireRequest) {
  return execute(async () => {
    const principal = await authorizePatrol('review')
    rejectQuery(request.url)
    const body = await readJsonBody(new Request(request.url, { method: request.method, headers: request.headers, body: request.body ?? null }), 8192, { rejectDuplicateKeys: true })
    let due: number
    try { due = routeDue(request.getParam('due') ?? '') }
    catch { throw new PatrolReviewError(422) }
    return decidePatrolReview(request.getParam('schedule') ?? '', due, body, principal)
  })
}

export function consumePatrolReviewHttp(request: WireRequest) {
  return execute(async () => {
    const principal = await authorizePatrol('consume')
    rejectQuery(request.url)
    const body = await readJsonBody(new Request(request.url, { method: request.method, headers: request.headers, body: request.body ?? null }), 8192, { rejectDuplicateKeys: true })
    let due: number
    try { due = routeDue(request.getParam('due') ?? '') }
    catch { throw new PatrolReviewError(422) }
    return consumePatrolReview(request.getParam('schedule') ?? '', due, body, principal)
  })
}
