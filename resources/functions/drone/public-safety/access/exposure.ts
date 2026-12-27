import { env } from '@stacksjs/env'
import { normalizeRequestPath } from '@stacksjs/router'

const adminSegments = ['dashboard', 'models', 'buddy', 'queries', 'logs', 'errors', 'requests', 'jobs'] as const
const exposureHeaders = { 'Cache-Control': 'private, no-store', 'Cross-Origin-Resource-Policy': 'same-origin', 'Vary': 'Authorization, Cookie', 'X-Content-Type-Options': 'nosniff', 'Content-Type': 'application/json; charset=utf-8' }

function activeApiPrefix(): string {
  const raw = typeof env.API_PREFIX === 'string' ? env.API_PREFIX.trim().replace(/^\/+|\/+$/g, '') : ''
  return raw ? `/${raw.toLowerCase()}` : '/api'
}

/** Generic dashboard/model administration is outside this app's incident-scoped API.
 * Keep this boundary even when a deployment explicitly mounts framework bundles.
 * It does not replace the native authentication and membership checks on incident routes.
 */
export async function incidentDataExposureBoundary(request: Request, next: () => Promise<Response | null> | Response | null) {
  let pathname: string | null = null
  try { pathname = new URL(request.url).pathname }
  catch { pathname = null }
  const normalized = pathname === null ? null : normalizeRequestPath(pathname)
  const path = normalized ? normalized.toLowerCase() : null
  const prefix = activeApiPrefix()
  const prefixes = prefix === '/api' ? ['/api'] : ['/api', prefix]
  const reserved = [
    ...prefixes.flatMap(base => adminSegments.map(segment => `${base}/${segment}`)),
    '/buddy', '/models', '/dashboard',
  ]
  if (path === null || reserved.some(item => path === item || path.startsWith(`${item}/`))) {
    if (request.method.toUpperCase() === 'HEAD') return new Response(null, { status: 404, headers: exposureHeaders })
    return Response.json({ error: 'Not Found' }, { status: 404, headers: exposureHeaders })
  }
  return next()
}
