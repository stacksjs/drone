import { describe, expect, it } from 'bun:test'
import { stepNormalizedCursorKey } from '../../resources/functions/drone/agriculture/photo-pixel'
import { openPatrolReview } from '../../resources/functions/drone/navigation/review/client'
import { openIncidentExecution } from '../../resources/functions/drone/public-safety/execution/client'
import { openIncidentWorkspace } from '../../resources/functions/drone/public-safety/workspace/client'
import { sliceFilteredItems } from '../../resources/functions/drone/shared/list-filter'

function makeWorkspaceSnapshot(options: {
  sequence?: number
  canCoordinate?: boolean
  canOpenSectors?: boolean
  offerKey?: string | null
  hasSource?: boolean
} = {}) {
  const sequence = options.sequence ?? 1
  const canCoordinate = options.canCoordinate ?? true
  const digest = 'a'.repeat(64)
  return {
    profile: 'incident-workspace-v1',
    scope: 'scope-1',
    throughSequence: sequence,
    availableUntil: new Date(Date.now() + 60_000).toISOString(),
    viewer: { accountId: 1, canCoordinate },
    incident: {
      key: 'inc-1',
      revision: 1,
      version: sequence,
      status: 'active',
      purpose: 'search',
      coordinatorId: 1,
      membership: { role: canCoordinate ? 'coordinator' : 'observer', version: 1 },
      config: { sectors: [{ id: 'north' }] },
    },
    handover: {
      assignment: { coordinatorId: 1, version: sequence },
      offer: options.offerKey
        ? {
            key: options.offerKey,
            state: 'pending',
            digest: 'b'.repeat(64),
            assignment: { coordinatorId: 1, version: sequence },
            recipientUserId: 2,
            source: { digest },
            contextThroughSequence: sequence,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          }
        : null,
      briefing: options.offerKey
        ? {
            entries: [],
            hasMore: false,
            cursor: undefined,
            newerContext: { observations: 0, reviews: 0 },
            acknowledgementRequired: { offerDigest: 'b'.repeat(64), sourceDigest: digest, contextThroughSequence: sequence },
          }
        : null,
      actionability: {
        canOffer: false,
        canAccept: Boolean(options.offerKey),
        canDecline: false,
        canCancel: false,
      },
    },
    actions: { canRegisterSource: canCoordinate, canObserve: canCoordinate, canReview: canCoordinate },
    sectors: {
      opened: false,
      findUnderReview: false,
      successChance: 0,
      findBasis: null,
      sectors: [],
      actions: { canOpen: options.canOpenSectors ?? true, canCheckIn: false, canResumeSearch: false },
    },
    sources: {
      entries: options.hasSource ? [{ digest, createdSequence: 1, uploaderId: 1 }] : [],
      hasMore: false,
      cursor: null,
    },
    selected: options.hasSource
      ? {
          source: { digest, createdSequence: 1, uploaderId: 1 },
          contextThroughSequence: sequence,
          newerContext: { observations: 0, reviews: 0 },
          entries: [],
          hasMore: false,
          cursor: null,
        }
      : null,
    recipients: null,
  }
}

describe('Wave 9 Chunk 11: frontend workspace, execution, patrol clients and list filtering', () => {
  it('W9-11.1: background poll/SSE refresh while busy does not abort or discard an in-flight POST mutation', async () => {
    let onConn: (() => void) | undefined
    let onMsg: ((frame: { channel: string, event: string, data: unknown }) => void) | undefined
    let postSignal: AbortSignal | undefined
    let resolvePost!: (response: Response) => void
    let getCount = 0
    const ws = openIncidentWorkspace({
      refreshMs: 15,
      stream: (opts) => {
        onConn = opts.onConnected
        onMsg = opts.onMessage
        return { close() {} }
      },
      request: async (path, init) => {
        if (init?.method === 'POST') {
          postSignal = init.signal ?? undefined
          return new Promise<Response>((resolve) => {
            resolvePost = resolve
          })
        }
        getCount++
        if (getCount === 1) return Response.json(makeWorkspaceSnapshot({ sequence: 1 }))
        return Response.json(makeWorkspaceSnapshot({ sequence: 2 }))
      },
    })

    ws.connect('inc-1', 'a'.repeat(40))
    onConn?.()
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(ws.get().status).toBe('current')
    const getsBeforeMutation = getCount

    const pendingMutation = ws.openSectors({
      chances: [{ sectorId: 'north', chance: 0.5 }],
      contactTimeoutSeconds: 900,
      offerSeconds: 300,
      maxSectorsPerMember: 1,
    })

    await new Promise(resolve => setTimeout(resolve, 45))
    onMsg?.({ channel: 'incident-workspace', event: 'refresh', data: {} })
    await new Promise(resolve => setTimeout(resolve, 10))

    // Neither interval polls nor SSE refresh frames should have fired a GET or aborted the POST while busy.
    expect(getCount).toBe(getsBeforeMutation)
    expect(postSignal?.aborted).toBe(false)
    expect(ws.get().busy).toBe(true)

    resolvePost(Response.json({ ok: true }))
    const accepted = await pendingMutation
    expect(accepted).toBe(true)
    expect(ws.get().status).toBe('current')
    expect(ws.get().busy).toBe(false)
    ws.close()
  })

  it('W9-11.4 & W9-11.10: selectOffer clears stale source/reviews, recovers non-fatally on 404, and command() returns true on authority change', async () => {
    let onConn: (() => void) | undefined
    const validOfferKey = '11111111-1111-4111-8111-111111111111'
    const missingOfferKey = '22222222-2222-4222-8222-222222222222'
    let authorityChanged = false
    const ws = openIncidentWorkspace({
      refreshMs: 60_000,
      stream: (opts) => {
        onConn = opts.onConnected
        return { close() {} }
      },
      request: async (path, init) => {
        if (init?.method === 'POST' && path.endsWith('/handover/decision')) {
          authorityChanged = true
          return Response.json({ ok: true })
        }
        if (path.includes(`offerKey=${missingOfferKey}`)) {
          return new Response(null, { status: 404 })
        }
        if (path.includes(`offerKey=${validOfferKey}`)) {
          return Response.json(makeWorkspaceSnapshot({
            sequence: authorityChanged ? 3 : 2,
            canCoordinate: !authorityChanged,
            offerKey: authorityChanged ? null : validOfferKey,
          }))
        }
        return Response.json(makeWorkspaceSnapshot({
          sequence: authorityChanged ? 3 : 1,
          canCoordinate: !authorityChanged,
          hasSource: true,
        }))
      },
    })

    ws.connect('inc-1', 'a'.repeat(40))
    onConn?.()
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(ws.get().status).toBe('current')

    // Missing offer UUID should NOT wipe credentials (must stay current with non-fatal error)
    ws.selectOffer(missingOfferKey)
    expect(ws.get().source).toBeNull()
    expect(ws.get().reviews).toBeNull()
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(ws.get().status).toBe('current')
    expect(ws.get().error).toContain('unavailable or expired')

    // Valid offer accept changes authority (causing refresh() to discard()); command() must still return true
    ws.selectOffer(validOfferKey)
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(ws.get().status).toBe('current')
    const accepted = await ws.decide('accept', true)
    expect(accepted).toBe(true)
    expect(ws.get().status).toBe('current')
    ws.close()
  })

  it('W9-11.2: execution client does not set unknownAdmission when post-admission reconcileSource fails transiently', async () => {
    const digest = 'c'.repeat(64)
    const executionId = '33333333-3333-4333-8333-333333333333'
    const intentId = '44444444-4444-4444-8444-444444444444'
    let admitted = false
    const makeExecution = () => ({
      execution: executionId,
      intent: intentId,
      scope: 'scope-1',
      profile: 'owned-public-safety-collection-v1',
      identityAuthenticated: true,
      sourceIdentityAuthenticated: false,
      physicalFlightEnabled: false,
      physicalThermalVerified: false,
      scenario: 'nominal',
      seconds: 10,
      phase: 'completed',
      reason: 'completed',
      producer: 'finished',
      admission: admitted ? 'confirmed' : 'unsubmitted',
      availableUntil: new Date(Date.now() + 60_000).toISOString(),
      latestEvent: null,
      completion: { digest, captures: 1 },
    })

    const client = openIncidentExecution({
      endpoint: () => '/api/public-safety/incidents/inc-1/workspace/execution',
      request: async (path, init) => {
        if (init?.method === 'POST' && path.endsWith('/admission')) {
          admitted = true
          return Response.json({ ok: true })
        }
        return Response.json(makeExecution())
      },
      stream: () => ({ close() {} }),
      refreshWorkspace: async () => {},
      sourceExists: async () => {
        throw new Error('transient 500 during reconcileSource')
      },
    })

    client.sync({ available: true, canMutate: true, scope: 'scope-1', version: 1, catalogDigests: [] })
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(client.get().execution?.phase).toBe('completed')

    const ok = await client.admit()
    expect(ok).toBe(true)
    expect(client.get().unknownAdmission).toBe(false)
    expect(client.get().error).toBe('')
    client.close()
  })

  it('W9-11.3: patrol review client drops in-flight poll read that finishes during an active submit()', async () => {
    const baseRecord = {
      canonicalVersion: 'patrol-auth-review-v1',
      scheduleKey: 'sched-1',
      scheduleVersion: 1,
      ownerUserId: 7,
      occurrences: [{ dueUtcMs: 1000, state: 'awaiting-review', scopeDigest: 'd'.repeat(64) }],
      audit: [],
      launchAuthorized: false,
      chargeAuthorized: false,
      physicalFlightEnabled: false,
      executionState: 'not-requested',
    }
    let getCount = 0
    let resolveStaleGet!: (res: Response) => void
    let resolvePost!: (res: Response) => void

    const client = openPatrolReview({
      refreshMs: 60_000,
      request: async (_url, init) => {
        if (init?.method === 'POST') {
          return new Promise<Response>((resolve) => {
            resolvePost = resolve
          })
        }
        getCount++
        if (getCount === 1) return Response.json(baseRecord)
        if (getCount === 2) {
          return new Promise<Response>((resolve) => {
            resolveStaleGet = resolve
          })
        }
        return Response.json({
          ...baseRecord,
          scheduleVersion: 2,
          occurrences: [{ dueUtcMs: 1000, state: 'approved', scopeDigest: 'd'.repeat(64) }],
        })
      },
    })

    const errorsSeenDuringBusy: string[] = []
    const statusesSeenDuringBusy: string[] = []
    const unsub = client.subscribe((v) => {
      if (v.busy) {
        errorsSeenDuringBusy.push(v.error)
        statusesSeenDuringBusy.push(v.status)
      }
    })

    await client.connect('sched-1', 'a'.repeat(40))
    expect(client.get().status).toBe('current')

    // Start a background poll GET that hangs, then start submit()
    const stalePoll = client.refresh()
    const submitPromise = client.decide(1000, 'approve')
    expect(client.get().busy).toBe(true)

    // Complete the stale poll with 503 while submit() is still in flight
    resolveStaleGet(new Response(null, { status: 503 }))
    await stalePoll

    expect(errorsSeenDuringBusy.every(err => err === '')).toBe(true)
    expect(statusesSeenDuringBusy.every(st => st === 'current')).toBe(true)

    resolvePost(Response.json({ ok: true }))
    const ok = await submitPromise
    expect(ok).toBe(true)
    expect(client.get().status).toBe('current')
    expect(client.get().error).toBe('')
    unsub()
    client.close()
  })

  it('W9-1.15 / W9-11.21: sliceFilteredItems filters even when items.length <= limit', () => {
    const small = ['alpha', 'beta', 'gamma']
    expect(sliceFilteredItems(small, 'bet', (item, q) => item.includes(q), { limit: 250 })).toEqual(['beta'])
    expect(sliceFilteredItems(small, 'zzz', (item, q) => item.includes(q), { limit: 250 })).toEqual([])
    expect(sliceFilteredItems(small, '', (item, q) => item.includes(q), { limit: 250 })).toEqual(small)
  })

  it('W9-12.6: stepNormalizedCursorKey supports Alt+Arrow 1-pixel fine stepping on 32 MP images', () => {
    let prevented = false
    const makeKey = (key: string, altKey = false, shiftKey = false) => ({
      key,
      altKey,
      shiftKey,
      preventDefault() { prevented = true },
    }) as unknown as KeyboardEvent
    const fine = stepNormalizedCursorKey(makeKey('ArrowRight', true), { x: 0.5, y: 0.5 }, { width: 6000, height: 5333 })
    expect(prevented).toBe(true)
    expect(fine).toEqual({ x: Number((0.5 + 1 / 6000).toFixed(6)), y: 0.5 })
    const fineDefaultBounds = stepNormalizedCursorKey(makeKey('ArrowDown', true), { x: 0.5, y: 0.5 })
    expect(fineDefaultBounds).toEqual({ x: 0.5, y: 0.501 })
    const coarse = stepNormalizedCursorKey(makeKey('ArrowLeft', false, true), { x: 0.5, y: 0.5 })
    expect(coarse).toEqual({ x: 0.45, y: 0.5 })
  })
})
