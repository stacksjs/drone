import { describe, expect, it } from 'bun:test'
import { openPatrolReview } from '../../resources/functions/drone/navigation/review/client'
import { openIncidentExecution } from '../../resources/functions/drone/public-safety/execution/client'
import { openIncidentWorkspace } from '../../resources/functions/drone/public-safety/workspace/client'
import { countFilteredMatches } from '../../resources/functions/drone/shared/list-filter'

describe('Wave 8 Chunk 12: frontend workspace, execution, patrol clients and filters', () => {
  it('W8-12.1 & W8-12.3: workspace retries immediately on 409 and keeps expiry timer armed after authority change', async () => {
    let calls = 0
    const makeSnap = (canCoordinate: boolean, ttlMs: number) => ({
      profile: 'incident-workspace-v1',
      scope: 'scope-1',
      throughSequence: calls,
      availableUntil: new Date(Date.now() + ttlMs).toISOString(),
      viewer: { accountId: 1, canCoordinate },
      incident: { key: 'inc-1', revision: 1, version: calls, status: 'active', purpose: 'search', coordinatorId: 1, membership: { role: canCoordinate ? 'coordinator' : 'observer', version: 1 }, config: { sectors: [] } },
      handover: { assignment: null, briefing: null },
      actions: { canRegisterSource: canCoordinate, canObserve: canCoordinate, canReview: canCoordinate },
      sectors: { opened: false, findUnderReview: false, successChance: 0, sectors: [], actions: { canOpen: false, canCheckIn: false, canResumeSearch: false } },
      sources: { entries: [], hasMore: false, cursor: null },
      selected: null,
      recipients: null,
    })
    let onConn: (() => void) | undefined
    const statuses: string[] = []
    const ws = openIncidentWorkspace({
      refreshMs: 60_000,
      stream: (opts) => {
        onConn = opts.onConnected
        return { close() {} }
      },
      request: async () => {
        calls++
        if (calls === 1) return Response.json(makeSnap(true, 60_000))
        if (calls === 2) return new Response(null, { status: 409 })
        // Authority changes (canCoordinate flips false) with short 60ms expiry!
        return Response.json(makeSnap(false, 60))
      },
    })
    const unsub = ws.subscribe(v => statuses.push(v.status))
    ws.connect('inc-1', 'a'.repeat(40))
    onConn?.()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(ws.get().status).toBe('current')
    // Trigger refresh -> hits 409 on call 2, immediately retries call 3 and reaches 'current'
    await ws.refresh()
    expect(calls).toBe(3)
    expect(ws.get().status).toBe('current')
    // Because deadline() ran AFTER discard() on authority change, the 60ms timer MUST fire!
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(calls).toBeGreaterThanOrEqual(4)
    unsub()
    ws.disconnect()
  })

  it('W8-12.2: execution client conceals and shows error on terminal SSE onError', async () => {
    let onErr: ((info: { terminal?: boolean }) => void) | undefined
    const client = openIncidentExecution({
      endpoint: () => '/api/public-safety/incidents/inc-1/execution',
      request: async () => Response.json({
        execution: '11111111-1111-4111-8111-111111111111',
        intent: '22222222-2222-4222-8222-222222222222',
        scope: 'scope-1',
        profile: 'owned-public-safety-collection-v1',
        identityAuthenticated: true,
        sourceIdentityAuthenticated: false,
        physicalFlightEnabled: false,
        physicalThermalVerified: false,
        scenario: 'nominal',
        seconds: 10,
        phase: 'running',
        reason: null,
        producer: 'running',
        admission: 'unsubmitted',
        availableUntil: new Date(Date.now() + 60_000).toISOString(),
        latestEvent: null,
        completion: null,
      }),
      stream: (opts) => {
        onErr = opts.onError as typeof onErr
        return { close() {} }
      },
      refreshWorkspace: async () => {},
    })
    const errors: string[] = []
    const unsub = client.subscribe(v => errors.push(v.error))
    client.sync({ available: true, canMutate: true, scope: 'scope-1', version: 1, catalogDigests: [] })
    await new Promise(resolve => setTimeout(resolve, 20))
    onErr?.({ terminal: true })
    expect(errors.at(-1)).toContain('Execution progress stream ended')
    unsub()
    client.close()
  })

  it('W8-12.6: patrol review client restores unresolved-write warning after transient read recovery', async () => {
    let readCount = 0
    const baseRecord = {
      canonicalVersion: 'patrol-auth-review-v1',
      scheduleKey: 'sched-1',
      scheduleVersion: 1,
      ownerUserId: 7,
      occurrences: [{ dueUtcMs: 1000, state: 'awaiting-review', scopeDigest: 'b'.repeat(64) }],
      audit: [],
      launchAuthorized: false,
      chargeAuthorized: false,
      physicalFlightEnabled: false,
      executionState: 'not-requested',
    }
    const client = openPatrolReview({
      refreshMs: 60_000,
      request: async (_url, init) => {
        if (init?.method === 'POST') return new Response(null, { status: 500 })
        readCount++
        if (readCount === 2) return new Response(null, { status: 503 })
        return Response.json(baseRecord)
      },
    })
    const views: { status: string, error: string }[] = []
    const unsub = client.subscribe(v => views.push({ status: v.status, error: v.error }))
    await client.connect('sched-1', 'a'.repeat(40))
    // Trigger an ambiguous 500 write via decide -> afterWrite() triggers readCount=2 (503 -> stale with read error)
    await client.decide(1000, 'approve')
    expect(views.at(-1)?.status).toBe('stale')
    // Following read (readCount=3) recovers to 'current' with write still unsaved -> must restore unresolved-write message
    await client.refresh()
    expect(views.at(-1)?.status).toBe('current')
    expect(views.at(-1)?.error).toContain('unresolved')
    unsub()
    client.disconnect()
  })

  it('W8-12.14: countFilteredMatches accurately reports zero matches independent of pinned items', () => {
    const items = ['alpha', 'beta', 'gamma']
    expect(countFilteredMatches(items, 'zzz', (x, q) => x.includes(q))).toBe(0)
    expect(countFilteredMatches(items, 'a', (x, q) => x.includes(q))).toBe(3)
    expect(countFilteredMatches(items, '', (x, q) => x.includes(q))).toBe(3)
  })
})
