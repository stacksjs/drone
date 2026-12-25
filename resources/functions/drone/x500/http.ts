import { publicX500Readiness, runX500Doctor } from './doctor'

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }

/** Read-only local readiness report for the /setup workspace. Never exposes secrets, serial numbers or coordinates. */
export function x500ReadinessResponse(): Response {
  return Response.json(publicX500Readiness(runX500Doctor()), { headers })
}
