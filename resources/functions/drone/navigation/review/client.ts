import type { readPatrolReviewSchedule } from './service'
import { isValidBearerToken, randomUuidV4, withTimeoutSignal } from '../../shared/browser-files'

/** The owner's stored schedule exactly as the read endpoint returns it. */
export type PatrolReviewRecord = Awaited<ReturnType<typeof readPatrolReviewSchedule>>
export type PatrolReviewOccurrence = PatrolReviewRecord['occurrences'][number]
export type PatrolReviewOperation = 'approve' | 'deny' | 'consume'
export interface PatrolReviewView {
  /** `stale` keeps the last read visible but refuses every write until a read succeeds. */
  status: 'disconnected' | 'connecting' | 'current' | 'stale' | 'refused'
  scheduleKey: string
  record: PatrolReviewRecord | null
  busy: boolean
  error: string
  notice: string
  /** A write whose outcome is unknown. Other writes wait until it is resolved. */
  unresolved: string | null
}
export interface PatrolReviewDraft { sessionId: string, bootId: string, resets: string, first: boolean, second: boolean }
interface PatrolReviewClientOptions {
  request?: (path: string, init?: RequestInit) => Promise<Response>
  refreshMs?: number
  requestTimeoutMs?: number
}
interface PendingWrite { path: string, body: string, requestId: string, label: string }

const root = '/api/patrol/reviews'
/** These two model times are the only ones the review API accepts. */
export const patrolReviewTimes = Object.freeze([
  Object.freeze({ id: 'first', atMs: 2000, dueUtcMs: 1767225600000 }),
  Object.freeze({ id: 'second', atMs: 60000, dueUtcMs: 1767225660000 }),
])
const origin = '{"latitudeDeg":0,"longitudeDeg":0,"ellipsoidHeightM":100}'
const refusals: Record<number, string> = {
  403: 'This credential may not do that, or another credential made the approval.',
  404: 'That flight is not part of this schedule.',
  409: 'Nothing was saved. The schedule changed, the approval ended, or the schedule limit was reached. Read the current state before trying again.',
  422: 'Nothing was saved. Check the values and try again.',
  429: 'Too many requests. Nothing was saved. Wait before trying again.',
}
class PatrolWireFailure extends Error { constructor(readonly status: number) { super('Patrol review request refused') } }

export function patrolReviewBody(requestId: string, scheduleKey: string, draft: PatrolReviewDraft) {
  const decisions = patrolReviewTimes.filter(time => draft[time.id as 'first' | 'second']).map(time => ({ kind: 'flight', id: time.id, atMs: time.atMs, dueUtcMs: time.dueUtcMs, decision: 'approve' }))
  return {
    requestId, scheduleKey,
    input: { profile: 'nominal', unsignedLocalReview: true, enableCharge: false, decisions },
    binding: { vehicleId: 'navigation-vehicle', padId: 'pad', planId: 'local-survey-demo', profile: 'nominal-contact-partial-charge-v1', sessionId: draft.sessionId, bootId: draft.bootId, reference: `${draft.bootId}:${draft.resets}`, origin },
  }
}

/** Browser screen model. The credential lives only in this closure while connected. */
export function openPatrolReview(settings: PatrolReviewClientOptions = {}) {
  const transport = settings.request ?? ((path: string, init?: RequestInit) => fetch(path, init))
  const listeners = new Set<(view: PatrolReviewView) => void>()
  const empty: PatrolReviewView = { status: 'disconnected', scheduleKey: '', record: null, busy: false, error: '', notice: '', unresolved: null }
  let view = empty, credential: string | null = null, owner: number | null = null, generation = 0, writeEpoch = 0
  let write: PendingWrite | null = null, reading: Promise<void> | null = null
  let poll: ReturnType<typeof setInterval> | undefined
  let detachVisibility: (() => void) | null = null
  const pending = new Set<AbortController>()
  const requestTimeoutMs = settings.requestTimeoutMs ?? 15000

  function publish(patch: Partial<PatrolReviewView>) {
    view = { ...view, ...patch }
    for (const listener of listeners) listener(view)
  }
  function disconnect(error = '', refused = false) {
    generation++
    credential = null; owner = null; write = null; reading = null
    clearInterval(poll)
    detachVisibility?.(); detachVisibility = null
    for (const request of pending) request.abort()
    pending.clear()
    publish({ ...empty, status: refused ? 'refused' : 'disconnected', error })
  }
  async function send(path: string, body?: string): Promise<unknown> {
    if (!credential) throw new Error('No current patrol connection')
    const controller = new AbortController()
    pending.add(controller)
    const { signal, cleanup } = withTimeoutSignal(controller.signal, requestTimeoutMs)
    try {
      const headers: Record<string, string> = { Accept: 'application/json', Authorization: `Bearer ${credential}` }
      if (body !== undefined) headers['Content-Type'] = 'application/json'
      const response = await transport(path, { method: body === undefined ? 'GET' : 'POST', headers, body, signal, cache: 'no-store', credentials: 'omit', redirect: 'error', mode: 'same-origin' })
      if (!response.ok) throw new PatrolWireFailure(response.status)
      return await response.json()
    }
    finally { cleanup(); pending.delete(controller) }
  }
  function checked(value: unknown): PatrolReviewRecord {
    const record = value as PatrolReviewRecord
    if (!record || record.canonicalVersion !== 'patrol-auth-review-v1' || record.scheduleKey !== view.scheduleKey || !Number.isSafeInteger(record.scheduleVersion) || !Number.isSafeInteger(record.ownerUserId) || !Array.isArray(record.occurrences) || !Array.isArray(record.audit)
      || record.launchAuthorized !== false || record.chargeAuthorized !== false || record.physicalFlightEnabled !== false || record.executionState !== 'not-requested') throw new Error('Unexpected patrol response')
    return record
  }
  async function read(clearError = false): Promise<void> {
    const current = generation
    const readWriteEpoch = writeEpoch
    try {
      const record = checked(await send(`${root}/${view.scheduleKey}`))
      if (current !== generation || readWriteEpoch !== writeEpoch || view.busy) return
      if (owner !== null && owner !== record.ownerUserId) { disconnect('The account changed. Connect again.', true); return }
      owner = record.ownerUserId
      const saved = write && !view.busy && record.audit.some(entry => entry.requestId === write!.requestId)
      if (saved) write = null
      publish({
        record,
        status: 'current',
        unresolved: write?.label ?? null,
        ...(saved
          ? { error: '', notice: 'The interrupted request was saved.' }
          : write
            ? { error: 'The earlier request outcome is still unresolved. Review current records before retrying or sending another decision.' }
            : (clearError || view.status === 'stale') ? { error: '' } : {}),
      })
    }
    catch (failure) {
      if (current !== generation || readWriteEpoch !== writeEpoch || view.busy) return
      if (failure instanceof PatrolWireFailure && [401, 403, 404].includes(failure.status)) {
        // An unresolved create has no schedule to read yet. Keep it so the same request can be sent again.
        if (failure.status === 404 && write?.path === root) { publish({ status: 'stale' }); return }
        disconnect(failure.status === 404 ? 'No schedule with this key is available to this account.' : view.notice === 'Saved.' ? 'The request was saved, but this credential cannot read the schedule.' : 'This credential cannot read patrol reviews.', true)
        return
      }
      publish({ status: 'stale', error: 'The current state could not be read. Decisions are paused.' })
    }
  }
  /** Overlapping refreshes share one read. */
  function refresh(clearError = false): Promise<void> {
    if (!credential) return Promise.resolve()
    if (reading) return reading
    const operation = read(clearError).finally(() => { if (reading === operation) reading = null })
    reading = operation
    return operation
  }
  function begin(key: string, token: string): boolean {
    disconnect()
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(key) || !isValidBearerToken(token)) { publish({ error: 'Enter a valid schedule key and credential.' }); return false }
    credential = token
    publish({ status: 'connecting', scheduleKey: key, error: '' })
    poll = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (!view.busy) void refresh()
    }, settings.refreshMs ?? 10000)
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      const currentGen = generation
      const onVisibility = () => {
        if (currentGen === generation && document.visibilityState === 'visible' && !view.busy) void refresh()
      }
      document.addEventListener('visibilitychange', onVisibility)
      detachVisibility = () => document.removeEventListener('visibilitychange', onVisibility)
    }
    return true
  }
  async function submit(request: PendingWrite): Promise<boolean> {
    const current = generation, repeated = write === request
    writeEpoch++
    write = request
    publish({ busy: true, error: '', notice: '', unresolved: null })
    let error = ''
    try { await send(request.path, request.body) }
    catch (failure) {
      if (current !== generation) return false
      const status = failure instanceof PatrolWireFailure ? failure.status : 0
      if (status === 401) { disconnect('This credential is no longer valid. Connect again.', true); return false }
      if (status === 0 || status >= 500) {
        publish({ busy: false, unresolved: request.label, error: 'The answer was lost, so this may or may not have been saved.' })
        await afterWrite()
        return current === generation && write === null
      }
      // A refused repeat says nothing about the first attempt, whose answer was lost.
      if (repeated && status === 429) {
        publish({ busy: false, unresolved: request.label, error: 'Too many requests. The first attempt may have been saved. Wait before trying again.' })
        return false
      }
      error = repeated ? 'The repeat was refused. The first attempt may have been saved. Read the current state before trying again.' : refusals[status] ?? 'The request was refused. Nothing was saved.'
    }
    if (current !== generation) return false
    write = null
    if (error && request.path === root) { disconnect(error, true); return false }
    publish({ busy: false, error, notice: error ? '' : 'Saved.' })
    await afterWrite()
    return !error && current === generation
  }
  /** A read that started before the write finished may be older than it, so it does not count. */
  async function afterWrite() {
    await reading
    await refresh()
  }
  const free = () => !!credential && !view.busy && write === null
  return {
    get: () => view,
    subscribe(listener: (value: PatrolReviewView) => void) { listeners.add(listener); listener(view); return () => { listeners.delete(listener) } },
    connect(key: string, token: string) { return begin(key, token) ? refresh(true) : Promise.resolve() },
    disconnect: () => disconnect(),
    refresh: () => refresh(true),
    async create(key: string, token: string, draft: PatrolReviewDraft) {
      if (!draft.first && !draft.second) { publish({ error: 'Choose at least one flight.' }); return false }
      if (!begin(key, token)) return false
      const requestId = randomUuidV4()
      return submit({ path: root, requestId, body: JSON.stringify(patrolReviewBody(requestId, key, draft)), label: 'create this schedule' })
    },
    async decide(dueUtcMs: number, operation: PatrolReviewOperation) {
      const record = view.record, occurrence = record?.occurrences.find(entry => entry.dueUtcMs === dueUtcMs)
      if (!free() || view.status !== 'current' || !record || occurrence?.state !== (operation === 'consume' ? 'approved' : 'awaiting-review')) return false
      const requestId = randomUuidV4(), body = { expectedVersion: record.scheduleVersion, requestId, scopeDigest: occurrence.scopeDigest }
      return submit({ path: `${root}/${record.scheduleKey}/occurrences/${dueUtcMs}/${operation === 'consume' ? 'consume' : 'decision'}`, requestId, body: JSON.stringify(operation === 'consume' ? body : { ...body, decision: operation }), label: operation === 'consume' ? 'record this approval as used' : `${operation} this flight` })
    },
    /** Sends the identical bytes and request ID again, so the server can answer with the original receipt. */
    async retry() { return write && !view.busy && credential ? submit(write) : false },
    close() { disconnect(); listeners.clear() },
  }
}
