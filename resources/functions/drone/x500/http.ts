import { processSingleton } from '@stacksjs/actions/runtime'
import { authorizeCamera } from '../camera/http'
import { publicX500Readiness, runX500Doctor, runX500DoctorAsync } from './doctor'

const headers = {
  'Cache-Control': 'private, no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Vary': 'Authorization',
  'X-Content-Type-Options': 'nosniff',
}

const cacheTtlMs = 5000
type ReadinessPayload = ReturnType<typeof publicX500Readiness>
interface ReadinessState {
  cachedAtMs: number
  cachedPayload: ReadinessPayload | null
  inFlight: Promise<ReadinessPayload> | null
  generation: number
}

function readinessState(): ReadinessState {
  return processSingleton('@stacksjs/drone:x500-readiness-state', () => ({
    cachedAtMs: -Infinity,
    cachedPayload: null,
    inFlight: null,
    generation: 0,
  }))
}

/** Reset process-wide readiness cache and invalidate any older in-flight probe (for tests/reconfiguration). */
export function resetX500ReadinessCache(): void {
  const state = readinessState()
  state.generation++
  state.cachedAtMs = -Infinity
  state.cachedPayload = null
  state.inFlight = null
}

function rejectQuery(url?: string): Response | undefined {
  if (typeof url === 'string' && (url.split('#')[0] ?? '').includes('?')) {
    return Response.json({ error: 'Unexpected query parameters' }, { status: 422, headers })
  }
}

/**
 * Read-only local readiness report for in-process callers and tests.
 * Uses a monotonic TTL cache to avoid repeated probe runs and scrubs all
 * secrets, serial numbers, hostnames, token lengths, and filesystem paths.
 */
export function x500ReadinessResponse(options: { fresh?: boolean } = {}): Response {
  try {
    const state = readinessState()
    const now = performance.now()
    if (options.fresh || !state.cachedPayload || now < state.cachedAtMs || now - state.cachedAtMs > cacheTtlMs) {
      state.generation++
      state.inFlight = null
      state.cachedPayload = publicX500Readiness(runX500Doctor())
      state.cachedAtMs = now
    }
    return Response.json(state.cachedPayload, { headers })
  }
  catch {
    return Response.json({ error: 'Readiness check unavailable' }, { status: 503, headers })
  }
}

/**
 * Single-flight async readiness handler for HTTP routes: unconditionally requires
 * stateless bearer operator authorization (matching /api/camera/state), rejects
 * unexpected query strings, and coalesces concurrent non-blocking probe refreshes.
 */
export async function x500ReadinessAsyncResponse(
  request?: { url?: string, headers: Headers },
  options: {
    fresh?: boolean
    probe?: () => Promise<ReturnType<typeof runX500Doctor>>
    now?: () => number
    resetCache?: boolean
  } = {},
): Promise<Response> {
  const denied = authorizeCamera(request ?? { headers: new Headers() }) ?? rejectQuery(request?.url)
  if (denied) return denied
  try {
    const state = readinessState()
    if (options.resetCache) {
      resetX500ReadinessCache()
    }
    const clock = options.now ?? (() => performance.now())
    const runProbe = options.probe ?? runX500DoctorAsync
    const now = clock()
    if (!options.fresh && state.cachedPayload && now >= state.cachedAtMs && now - state.cachedAtMs <= cacheTtlMs) {
      return Response.json(state.cachedPayload, { headers })
    }
    if (options.fresh) {
      state.generation++
      state.inFlight = null
    }
    if (!state.inFlight) {
      const gen = state.generation
      const promise = runProbe().then((report) => {
        const next = publicX500Readiness(report)
        if (state.generation === gen) {
          state.cachedPayload = next
          state.cachedAtMs = clock()
        }
        return next
      }).finally(() => {
        if (state.inFlight === promise) state.inFlight = null
      })
      state.inFlight = promise
    }
    const payload = await state.inFlight
    return Response.json(payload, { headers })
  }
  catch {
    return Response.json({ error: 'Readiness check unavailable' }, { status: 503, headers })
  }
}
