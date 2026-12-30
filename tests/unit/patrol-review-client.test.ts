import { expect, test } from 'bun:test'
import { openPatrolReview, patrolReviewBody, patrolReviewTimes } from '../../resources/functions/drone/navigation/review/client'
import { normalizeCreate } from '../../resources/functions/drone/navigation/review/contract'
import vectors from '../fixtures/patrol-review/canonical-vectors.json'

// Controlled transport for screen-model behavior. Native Auth and SQL are covered by the patrol review fixtures.
const due = patrolReviewTimes[0]!.dueUtcMs
const draft = { sessionId: '123', bootId: '55', resets: '0,0,0,0,0', first: true, second: true }
type Entry = { requestId: string }
const record = (state = 'awaiting-review', version = 1, audit: Entry[] = [], ownerUserId = 7) => ({
  canonicalVersion: 'patrol-auth-review-v1', scheduleKey: 'morning', scheduleVersion: version, ownerUserId, launchAuthorized: false, chargeAuthorized: false, physicalFlightEnabled: false, executionState: 'not-requested',
  occurrences: [{ dueUtcMs: due, scopeDigest: 'a'.repeat(64), state }], audit,
})
type Call = { path: string, method: string, body: string | null }
function harness(answer: (call: Call, index: number) => Response | Promise<Response>) {
  const calls: Call[] = []
  const model = openPatrolReview({ refreshMs: 60000, request: async (path, init) => {
    const call = { path, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : null }
    expect(new Headers(init?.headers).get('authorization')).toMatch(/^Bearer /)
    expect(init).toMatchObject({ credentials: 'omit', cache: 'no-store', redirect: 'error' })
    expect(path).not.toContain('private')
    calls.push(call)
    return answer(call, calls.length)
  } })
  return { model, calls, writes: () => calls.filter(call => call.method === 'POST') }
}

test('the create body matches the server contract and its independent vector', () => {
  const body = patrolReviewBody(vectors.body.requestId, vectors.body.scheduleKey, draft)
  expect(normalizeCreate(body)).toEqual(normalizeCreate(vectors.body))
  expect(normalizeCreate(patrolReviewBody(vectors.body.requestId, 'one', { ...draft, first: false })).input.decisions.map(entry => entry.id)).toEqual(['second'])
})

test('a decision carries the version and digest on screen, and the credential never reaches the view', async () => {
  let state = 'awaiting-review', version = 1
  const { model, writes } = harness((call) => {
    if (call.method === 'POST') { state = 'approved'; version = 2; return Response.json({}) }
    return Response.json(record(state, version))
  })
  try {
    await model.connect('morning', 'private-token')
    expect(await model.decide(due, 'consume')).toBe(false)
    expect(writes()).toHaveLength(0)
    expect(await model.decide(due, 'approve')).toBe(true)
    expect(writes()[0]!.path).toBe(`/api/patrol/reviews/morning/occurrences/${due}/decision`)
    expect(JSON.parse(writes()[0]!.body!)).toMatchObject({ expectedVersion: 1, scopeDigest: 'a'.repeat(64), decision: 'approve' })
    expect(model.get()).toMatchObject({ status: 'current', notice: 'Saved.', record: { scheduleVersion: 2 } })
    expect(JSON.stringify(model.get())).not.toContain('private-token')
    expect(await model.decide(due, 'consume')).toBe(true)
    expect(Object.keys(JSON.parse(writes()[1]!.body!)).sort()).toEqual(['expectedVersion', 'requestId', 'scopeDigest'])
  }
  finally { model.close() }
})

test('a lost answer blocks other writes and only an explicit retry sends the same bytes again', async () => {
  let fail = true
  const { model, writes } = harness((call) => {
    if (call.method === 'GET') return Response.json(record())
    if (fail) throw new Error('connection reset')
    return Response.json({})
  })
  try {
    await model.connect('morning', 'private-token')
    expect(await model.decide(due, 'approve')).toBe(false)
    expect(model.get()).toMatchObject({ status: 'current', busy: false, unresolved: 'approve this flight' })
    expect(await model.decide(due, 'deny')).toBe(false)
    await model.refresh()
    expect(writes()).toHaveLength(1)
    fail = false
    expect(await model.retry()).toBe(true)
    expect(writes()[1]).toEqual(writes()[0]!)
    expect(model.get().unresolved).toBeNull()
    expect(await model.retry()).toBe(false)
  }
  finally { model.close() }
})

test('a lost answer resolves itself when the audit shows that the request was saved', async () => {
  const audit: Entry[] = []
  const { model } = harness((call) => {
    if (call.method === 'GET') return Response.json(record(audit.length ? 'approved' : 'awaiting-review', 1 + audit.length, audit))
    audit.push({ requestId: JSON.parse(call.body!).requestId })
    return new Response('{', { status: 200 })
  })
  try {
    await model.connect('morning', 'private-token')
    expect(await model.decide(due, 'approve')).toBe(true)
    expect(model.get()).toMatchObject({ unresolved: null, error: '', notice: 'The interrupted request was saved.' })
  }
  finally { model.close() }
})

test('a refused decision is not repeated and the current state is read again', async () => {
  let version = 1
  const { model, writes, calls } = harness((call) => {
    if (call.method === 'GET') return Response.json(record('awaiting-review', version))
    version = 2
    return new Response('{}', { status: 409 })
  })
  try {
    await model.connect('morning', 'private-token')
    expect(await model.decide(due, 'deny')).toBe(false)
    expect(writes()).toHaveLength(1)
    expect(calls.at(-1)!.method).toBe('GET')
    expect(model.get()).toMatchObject({ unresolved: null, record: { scheduleVersion: 2 } })
    expect(model.get().error).toStartWith('Nothing was saved.')
  }
  finally { model.close() }
})

test('a failed read keeps the record visible but pauses decisions, and lost access clears it', async () => {
  let status = 200
  const { model, writes } = harness(() => status === 200 ? Response.json(record()) : new Response('{}', { status }))
  try {
    await model.connect('morning', 'private-token')
    status = 503
    await model.refresh()
    expect(model.get()).toMatchObject({ status: 'stale', record: { scheduleVersion: 1 } })
    expect(await model.decide(due, 'approve')).toBe(false)
    status = 200
    await model.refresh()
    expect(model.get()).toMatchObject({ status: 'current', error: '' })
    status = 401
    await model.refresh()
    expect(model.get()).toMatchObject({ status: 'refused', record: null })
    expect(writes()).toHaveLength(0)
  }
  finally { model.close() }
})

test('a response for an earlier connection, another owner or an authorizing server is not shown', async () => {
  const waiting: Array<(response: Response) => void> = []
  const slow = harness(() => new Promise<Response>(resolve => waiting.push(resolve)))
  try {
    const first = slow.model.connect('morning', 'private-one'), second = slow.model.connect('morning', 'private-two')
    waiting[1]!(Response.json(record('awaiting-review', 1, [], 8)))
    waiting[0]!(Response.json(record('awaiting-review', 1, [], 7)))
    await Promise.all([first, second])
    expect(slow.model.get().record!.ownerUserId).toBe(8)
  }
  finally { slow.model.close() }
  let answer: object = record()
  const changing = harness(() => Response.json(answer))
  try {
    await changing.model.connect('morning', 'private-token')
    answer = { ...record(), launchAuthorized: true }
    await changing.model.refresh()
    expect(changing.model.get().status).toBe('stale')
    answer = record('awaiting-review', 1, [], 9)
    await changing.model.refresh()
    expect(changing.model.get()).toMatchObject({ status: 'refused', record: null })
  }
  finally { changing.model.close() }
})

test('creating keeps an unknown outcome for retry and reports a refusal without a connection', async () => {
  let mode: 'lost' | 'busy' | 'saved' | 'conflict' = 'lost'
  const { model, writes } = harness((call) => {
    if (call.method === 'GET') return mode === 'saved' ? Response.json(record()) : new Response('{}', { status: 404 })
    if (mode === 'lost') throw new Error('connection reset')
    return new Response('{}', { status: mode === 'saved' ? 201 : mode === 'busy' ? 429 : 409 })
  })
  try {
    expect(await model.create('morning', 'private-token', { ...draft, first: false, second: false })).toBe(false)
    expect(writes()).toHaveLength(0)
    expect(await model.create('morning', 'private-token', draft)).toBe(false)
    expect(model.get()).toMatchObject({ status: 'stale', record: null, unresolved: 'create this schedule' })
    // A busy server refused the repeat, not the first attempt.
    mode = 'busy'
    expect(await model.retry()).toBe(false)
    expect(model.get().unresolved).toBe('create this schedule')
    expect(model.get().error).not.toContain('Nothing was saved')
    mode = 'saved'
    expect(await model.retry()).toBe(true)
    expect(writes()[1]!.body).toBe(writes()[0]!.body)
    expect(writes()[2]!.body).toBe(writes()[0]!.body)
    expect(model.get()).toMatchObject({ status: 'current', record: { scheduleKey: 'morning' } })
    mode = 'conflict'
    expect(await model.create('morning', 'private-token', draft)).toBe(false)
    expect(model.get()).toMatchObject({ status: 'refused', unresolved: null })
    for (const key of ['Morning', '../x', '']) expect(await model.create(key, 'private-token', draft)).toBe(false)
    expect(writes()).toHaveLength(4)
  }
  finally { model.close() }
})
