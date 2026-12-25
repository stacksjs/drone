import { publicX500Readiness, runX500Doctor } from './doctor'

const headers = {
  'Cache-Control': 'private, no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
}

const cacheTtlMs = 5000
let cachedAtMs = -Infinity
let cachedPayload: ReturnType<typeof publicX500Readiness> | null = null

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
