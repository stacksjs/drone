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
 * Cached briefly to avoid blocking the event loop on repeated requests, and scrubbed of
 * secrets, serial numbers, hostnames, token lengths, and filesystem paths.
 */
export function x500ReadinessResponse(options: { fresh?: boolean } = {}): Response {
  const now = Date.now()
  if (options.fresh || !cachedPayload || now - cachedAtMs > cacheTtlMs) {
    cachedPayload = publicX500Readiness(runX500Doctor())
    cachedAtMs = now
  }
  return Response.json(cachedPayload, { headers })
}
