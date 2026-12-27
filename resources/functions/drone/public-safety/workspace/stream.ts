import { AsyncResource } from 'node:async_hooks'
import { processSingleton } from '@stacksjs/actions/runtime'
import { createBroadcastHub, createBroadcastResponse } from '@stacksjs/realtime'
import { getCurrentRequest, runWithRequest } from '@stacksjs/router'
import limits from '../../../../../config/workspace'
import { PublicSafetyAccessError } from '../access/errors'
import { assertIncidentDeadline, associateIncidentDeadline } from '../access/deadline'
import { privateHeaders } from '../access/http'
import { readWorkspaceAccess } from './policy'
import { isChannelBuffered, workspaceRefreshChannel } from './updates'

const streamCounters = processSingleton('@stacksjs/drone:public-safety-workspace-stream-counters', () => ({
  connections: 0,
  pendingChecks: 0,
  accounts: new Map<number, number>(),
  incidents: new Map<number, number>(),
}))
const headers = { ...privateHeaders, 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' }

function requireUnbuffered(channel: string): void {
  if (isChannelBuffered(channel)) throw new PublicSafetyAccessError(409, 'Workspace replay is unavailable')
}

/** Capture ALL async stores before the first native read, not the broadcaster's ORM scope. */
export function captureWorkspaceCheck(key: string) {
  const subscriber = getCurrentRequest()
  if (!subscriber) throw new PublicSafetyAccessError(401, 'A valid incident access token is required')
  let expectedScope: string | undefined
  const current = AsyncResource.bind(async () => runWithRequest(subscriber, async () => {
    const access = await readWorkspaceAccess(key, expectedScope)
    expectedScope ??= access.scope
    requireUnbuffered(workspaceRefreshChannel(access.incidentId))
    return access
  }))
  return async () => {
    if (streamCounters.pendingChecks >= limits.pendingChecks) throw new PublicSafetyAccessError(409, 'Workspace checks are busy')
    streamCounters.pendingChecks++
    const pending = Promise.resolve().then(() => current()).finally(() => { streamCounters.pendingChecks-- })
    void pending.catch(() => {})
    const began = performance.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const checked = await Promise.race([pending, new Promise<never>((resolve, reject) => {
        void resolve
        timer = setTimeout(() => reject(new PublicSafetyAccessError(404, 'Incident is unavailable')), limits.checkTimeoutMs)
      })])
      if (performance.now() - began >= limits.checkTimeoutMs) throw new PublicSafetyAccessError(404, 'Incident is unavailable')
      return checked
    }
    finally { clearTimeout(timer) }
  }
}

export async function openIncidentWorkspaceStream(check: ReturnType<typeof captureWorkspaceCheck>, signal: AbortSignal, head = false): Promise<Response> {
  const initial = await check()
  if (head) {
    const response = associateIncidentDeadline(new Response(null, { headers }), initial.deadline)
    assertIncidentDeadline(response)
    return response
  }
  const accountCount = streamCounters.accounts.get(initial.accountId) ?? 0, incidentCount = streamCounters.incidents.get(initial.incidentId) ?? 0
  if (streamCounters.connections >= limits.globalConnections || accountCount >= limits.accountConnections || incidentCount >= limits.incidentConnections) return Response.json({ error: 'Workspace connections are busy' }, { status: 429, headers: privateHeaders })
  streamCounters.connections++; streamCounters.accounts.set(initial.accountId, accountCount + 1); streamCounters.incidents.set(initial.incidentId, incidentCount + 1)
  const abort = new AbortController(), deadline = Math.min(initial.deadline, Date.now() + limits.lifetimeMs)
  let ended = false, released = false, reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const releaseSlot = () => {
    if (released) return
    released = true
    streamCounters.connections--
    for (const [map, id] of [[streamCounters.accounts, initial.accountId], [streamCounters.incidents, initial.incidentId]] as const) {
      const count = (map.get(id) ?? 1) - 1
      if (count) map.set(id, count)
      else map.delete(id)
    }
  }
  const releaseResources = () => {
    clearTimeout(timer)
    signal.removeEventListener('abort', finish)
    releaseSlot()
  }
  const finish = () => {
    if (ended) return
    ended = true; abort.abort()
    releaseResources()
    void reader?.cancel().catch(() => {})
  }
  signal.addEventListener('abort', finish, { once: true })
  timer = setTimeout(finish, Math.max(1, deadline - Date.now()))
  timer.unref()
  if (signal.aborted) {
    finish()
    return new Response(null, { status: 404, headers: privateHeaders })
  }
  try {
    createBroadcastHub()
    // The framework rechecks access on a heartbeat only once a minute by default. Here every frame needs current access.
    const native = await createBroadcastResponse({ channels: [workspaceRefreshChannel(initial.incidentId)], authorize: async () => {
      if (ended) return false
      try { const current = await check(); return !ended && Date.now() < Math.min(deadline, current.deadline) }
      catch { finish(); return false }
    }, signal: abort.signal, heartbeatMs: limits.heartbeatMs, reauthorizeIntervalMs: 0, maxPending: limits.nativePending, onClose: releaseResources })
    if (!native.ok || !native.body || ended) {
      void native.body?.cancel().catch(() => {})
      finish()
      return new Response(null, { status: 404, headers: privateHeaders })
    }
    reader = native.body.getReader()
    // Native framing stays opaque. Only one chunk can wait for current authority.
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const chunk = await reader!.read()
          if (chunk.done || ended) { finish(); controller.close(); return }
          if (chunk.value.byteLength > limits.frameBytes) { finish(); controller.close(); return }
          const current = await check()
          if (ended || Date.now() >= Math.min(deadline, current.deadline)) { finish(); controller.close(); return }
          controller.enqueue(chunk.value)
        }
        catch { finish(); try { controller.close() } catch { /* canceled */ } }
      },
      cancel() { finish() },
    }, { highWaterMark: 0 })
    return associateIncidentDeadline(new Response(body, { headers }), deadline)
  }
  catch (error) { finish(); throw error }
}
