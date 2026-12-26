import { normalizeRequestPath } from '@stacksjs/router'

/** Generic dashboard/model administration is outside this app's incident-scoped API.
 * Keep this boundary even when a deployment explicitly mounts framework bundles.
 * It does not replace the native authentication and membership checks on incident routes.
 */
export async function incidentDataExposureBoundary(request: Request, next: () => Promise<Response | null> | Response | null) {
  const normalized = normalizeRequestPath(new URL(request.url).pathname)
  const path = normalized ? normalized.toLowerCase() : null
  const reserved = ['/api/dashboard', '/api/models', '/api/buddy', '/api/queries', '/api/logs', '/api/errors', '/api/requests', '/api/jobs', '/buddy', '/models', '/dashboard']
  if (path === null || reserved.some(prefix => path === prefix || path.startsWith(`${prefix}/`))) return Response.json({ error: 'Not Found' }, { status: 404, headers: { 'Cache-Control': 'private, no-store', 'Cross-Origin-Resource-Policy': 'same-origin', 'Vary': 'Authorization, Cookie', 'X-Content-Type-Options': 'nosniff' } })
  return next()
}
