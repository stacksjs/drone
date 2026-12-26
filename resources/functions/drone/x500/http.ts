import { authorizeCamera } from '../camera/http'
import { publicX500Readiness, runX500Doctor } from './doctor'

const headers = {
  'Cache-Control': 'private, no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Vary': 'Authorization',
  'X-Content-Type-Options': 'nosniff',
}

const cacheTtlMs = 5000
let cachedAtMs = -Infinity
let cachedPayload: ReturnType<typeof publicX500Readiness> | null = null
let inFlight: Promise<ReturnType<typeof publicX500Readiness>> | null = null

function isLoopbackRequest(request?: { url?: string, headers?: Headers }): boolean {
  if (!request?.url) return true
  try {
    const host = new URL(request.url).hostname.toLowerCase()
    const forwarded = request.headers?.get('x-forwarded-for')
    if (forwarded) return false
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]' || host.endsWith('.localhost')
  }
  catch {
    return false
  }
}

/**
 * Read-only local readiness report for the /setup workspace.
 * Uses a monotonic TTL cache to avoid repeated probe runs and scrubs all
 * secrets, serial numbers, hostnames, token lengths, and filesystem paths.
 */
export function x500ReadinessResponse(options: { fresh?: boolean } = {}): Response {
  try {
    const now = performance.now()
    if (options.fresh || !cachedPayload || now - cachedAtMs > cacheTtlMs) {
      cachedPayload = publicX500Readiness(runX500Doctor())
      cachedAtMs = now
    }
    return Response.json(cachedPayload, { headers })
  }
  catch {
    return Response.json({ error: 'Readiness check unavailable' }, { status: 503, headers })
  }
}

/**
 * Single-flight async readiness handler for HTTP routes: requires loopback host or
 * bearer operator authorization, and coalesces concurrent refreshes.
 */
export async function x500ReadinessAsyncResponse(
  request?: { url?: string, headers: Headers },
  options: { fresh?: boolean } = {},
): Promise<Response> {
  if (request && !isLoopbackRequest(request)) {
    const denied = authorizeCamera(request)
    if (denied) return denied
  }
  try {
    const now = performance.now()
    if (!options.fresh && cachedPayload && now - cachedAtMs <= cacheTtlMs) {
      return Response.json(cachedPayload, { headers })
    }
    if (!inFlight) {
      inFlight = Promise.resolve().then(() => {
        const next = publicX500Readiness(runX500Doctor())
        cachedPayload = next
        cachedAtMs = performance.now()
        return next
      }).finally(() => { inFlight = null })
    }
    const payload = await inFlight
    return Response.json(payload, { headers })
  }
  catch {
    return Response.json({ error: 'Readiness check unavailable' }, { status: 503, headers })
  }
}
