import { describe, expect, test } from 'bun:test'
import cssConfig from '../../config/css'
import { capturePixel } from '../../resources/functions/drone/agriculture/photo-pixel'
import { cameraRequest } from '../../resources/functions/drone/camera/client'
import { openPatrolReview } from '../../resources/functions/drone/navigation/review/client'
import { openIncidentExecution } from '../../resources/functions/drone/public-safety/execution/client'
import { openIncidentWorkspace } from '../../resources/functions/drone/public-safety/workspace/client'
import { openFarmDemoPanel, resetFarmDemoBus, subscribeFarmDemoBus } from '../../resources/functions/drone/agriculture/demo-panel-bus'
import { formatTruncatedList, sliceFilteredItems, svgRingsPath } from '../../resources/functions/drone/shared/list-filter'
import { createSimulationRunner, yieldToMainThread } from '../../resources/functions/drone/shared/simulation-runner'
import { buildScoutSitePaths, scoutSiteDash } from '../../resources/functions/drone/agriculture/scout-view'

describe('Wave 7 Chunk 1 UI regressions and client state', () => {
  test('capturePixel resolves child img when @click fires on a focusable wrapper div', () => {
    const img = {
      tagName: 'IMG',
      complete: true,
      currentSrc: 'data:image/png;base64,abc',
      naturalWidth: 100,
      naturalHeight: 50,
      getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 100 }),
    }
    const wrapper = {
      tagName: 'DIV',
      querySelector: (sel: string) => sel === 'img' ? img : null,
    }
    const point = capturePixel(
      { width: 100, height: 50 },
      'data:image/png;base64,abc',
      { target: wrapper, currentTarget: wrapper, clientX: 110, clientY: 70 } as unknown as MouseEvent,
    )
    expect(point).toEqual({ x: 50, y: 25 })
  })

  test('css preflight overrides --focus-ring on both bg-emerald-950 and bg-emerald-900', () => {
    const customPreflight = cssConfig.preflights?.[1] as { getCSS: () => string }
    const css = customPreflight.getCSS()
    expect(css).toContain('.bg-emerald-950, .bg-emerald-900 { --focus-ring: #d9f99d; }')
  })

  test('cameraRequest rejects malformed 200 payloads missing tracking snapshot fields', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => Response.json({ status: 'running' }, { status: 200 })) as unknown as typeof fetch
    try {
      await expect(cameraRequest('a'.repeat(32))).rejects.toThrow('Invalid camera response')
    }
    finally {
      globalThis.fetch = originalFetch
    }
  })

  test('PatrolReviewClient clears prior 409 refusal error on explicit refresh()', async () => {
    const record = {
      canonicalVersion: 'patrol-auth-review-v1',
      scheduleKey: 'north-pad',
      scheduleVersion: 1,
      ownerUserId: 7,
      launchAuthorized: false,
      chargeAuthorized: false,
      physicalFlightEnabled: false,
      executionState: 'not-requested',
      binding: { vehicleId: 'v1', padId: 'p1', planId: 'pl1', sessionId: '1', reference: '1:0,0,0,0,0' },
      occurrences: [{ dueUtcMs: 1_700_000_000_000, state: 'awaiting-review', scopeDigest: 'd'.repeat(64), reviewedAt: null, reviewerUserId: null, expiresAt: null, consumedAt: null }],
      audit: [],
    }
    const client = openPatrolReview({
      refreshMs: 60_000,
      request: async (_path, init) => {
        if (init?.method === 'POST') return new Response(JSON.stringify({ error: 'conflict' }), { status: 409 })
        return Response.json(record)
      },
    })
    try {
      await client.connect('north-pad', 'a'.repeat(32))
      expect(client.get().status).toBe('current')
      const decided = await client.decide(1_700_000_000_000, 'approve')
      expect(decided).toBe(false)
      expect(client.get().error).toContain('Nothing was saved')
      await client.refresh()
      expect(client.get().error).toBe('')
    }
    finally {
      client.close()
    }
  })

  test('selectSource aborts in-flight detail loads and resets loadingSource/loadingReviews', async () => {
    const d1 = 'a'.repeat(64)
    const d2 = 'b'.repeat(64)
    const scope = '1'.repeat(64)
    const aborted: boolean[] = []
    let sourceCalls = 0
    const snapshot = (selectedDigest: string) => ({
      profile: 'incident-workspace-v1',
      scope,
      availableUntil: new Date(Date.now() + 300_000).toISOString(),
      throughSequence: 2,
      viewer: { accountId: 1, canCoordinate: true },
      incident: { key: 'inc-1', version: 1, revision: 'r1', purpose: 'search', coordinatorId: 1, status: 'active', membership: { role: 'coordinator', version: 1 } },
      actions: { canRegisterSource: false, canObserve: false, canReview: false, canOfferHandover: false, canAcceptHandover: false, canDeclineHandover: false, canCancelHandover: false, canRevokeMember: false, canOpenSectors: false, canCommandSectors: false },
      sources: { entries: [{ digest: d1, createdSequence: 1 }, { digest: d2, createdSequence: 2 }], hasMore: false, cursor: 2 },
      selected: { source: { digest: selectedDigest, uploaderId: 1 }, contextThroughSequence: 2, newerContext: { observations: 0, reviews: 0 }, entries: [], hasMore: false, cursor: 0 },
      handover: { activeOffer: null, briefing: null },
      recipients: { entries: [], hasMore: false, cursor: 0 },
      sectors: null,
    })
    const client = openIncidentWorkspace({
      refreshMs: 60_000,
      stream: (opts) => {
        queueMicrotask(() => opts.onConnected?.())
        return { close: () => {} }
      },
      request: async (path, init) => {
        if (path.includes(`/sources/${d1}`)) {
          sourceCalls++
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => { aborted.push(true); reject(new DOMException('Aborted', 'AbortError')) })
          })
        }
        const selected = path.includes(`sourceDigest=${d2}`) ? d2 : d1
        return Response.json(snapshot(selected))
      },
    })
    try {
      client.connect('inc-1', 't'.repeat(32))
      await Bun.sleep(20)
      expect(client.get().status).toBe('current')
      void client.loadSource()
      expect(sourceCalls).toBe(1)
      expect(client.get().loadingSource).toBe(true)
      client.selectSource(d2)
      expect(client.get().loadingSource).toBe(false)
      expect(client.get().loadingReviews).toBe(false)
      expect(aborted.length).toBe(1)
    }
    finally {
      client.disconnect()
    }
  })

  test('openIncidentExecution clears connected flag if stop() fails after stream teardown', async () => {
    const executionId = '11111111-1111-4111-8111-111111111111'
    const intentId = '22222222-2222-4222-8222-222222222222'
    const scope = 'c'.repeat(64)
    let onConnectedRef: (() => void) | undefined
    const client = openIncidentExecution({
      endpoint: () => '/api/public-safety/incidents/inc-1/workspace/execution',
      refreshWorkspace: async () => {},
      stream: (opts) => {
        onConnectedRef = opts.onConnected
        return { close: () => opts.onStatus?.(false) }
      },
      request: async (path, init) => {
        if (init?.method === 'POST' && path.endsWith('/close')) throw new Error('network down')
        return Response.json({
          execution: executionId,
          intent: intentId,
          scope,
          profile: 'owned-public-safety-collection-v1',
          identityAuthenticated: true,
          sourceIdentityAuthenticated: false,
          physicalFlightEnabled: false,
          physicalThermalVerified: false,
          phase: 'running',
          producer: 'running',
          admission: 'unsubmitted',
          availableUntil: new Date(Date.now() + 60_000).toISOString(),
          completion: null,
        })
      },
    })
    client.sync({ available: true, scope, canMutate: true, version: 1, catalogDigests: [] })
    await Bun.sleep(20)
    onConnectedRef?.()
    expect(client.get().connected).toBe(true)
    const stopped = await client.stop()
    expect(stopped).toBe(false)
    expect(client.get().connected).toBe(false)
    client.clear()
  })

  test('resetFarmDemoBus notifies active subscribers with initial state', () => {
    const seen: string[] = []
    const unsub = subscribeFarmDemoBus(state => seen.push(state.panel))
    try {
      openFarmDemoPanel('debrief')
      resetFarmDemoBus()
      expect(seen).toContain('debrief')
      expect(seen.at(-1)).toBe('tour')
    }
    finally {
      unsub()
    }
  })

  test('sliceFilteredItems bounds large lists to limit while pinning focused item', () => {
    const items = Array.from({ length: 400 }, (_, i) => ({ id: `site-${i}` }))
    const focused = items[399]!
    const sliced = sliceFilteredItems(items, '', () => true, { limit: 50, pinned: focused, sameItem: (a, b) => a.id === b.id })
    expect(sliced.length).toBe(51)
    expect(sliced[0]).toBe(focused)
    const filtered = sliceFilteredItems(items, 'site-39', (item, q) => item.id.includes(q), { limit: 50 })
    expect(filtered.every(item => item.id.includes('site-39'))).toBe(true)
  })

  test('formatTruncatedList truncates long lists with +N more suffix', () => {
    expect(formatTruncatedList([1, 2, 3], 5)).toBe('1, 2, 3')
    expect(formatTruncatedList([1, 2, 3, 4, 5], 3)).toBe('1, 2, 3, +2 more')
  })

  test('svgRingsPath batches markers into a single SVG path string', () => {
    const path = svgRingsPath([{ x: 10, y: 20 }, { x: 30, y: 40 }], 4)
    expect(path.startsWith('M6.5,20.5a4,4')).toBe(true)
    expect(path.split('M').length - 1).toBe(2)
    expect(svgRingsPath([], 4)).toBe('')
  })

  test('createSimulationRunner cancels pending and in-flight yieldable work cleanly', async () => {
    let timerCb: (() => void) | null = null
    const runner = createSimulationRunner((cb) => {
      return {
        start: () => { timerCb = cb },
        stop: () => { timerCb = null },
      }
    })
    let committed = false
    runner.run(async (ctx) => {
      await yieldToMainThread()
      if (!ctx.isCancelled()) committed = true
    })
    runner.cancel()
    expect(timerCb).toBeNull()

    let ranSecond = false
    runner.run(async (ctx) => {
      await yieldToMainThread()
      if (!ctx.isCancelled()) ranSecond = true
    })
    timerCb!()
    await Bun.sleep(20)
    expect(committed).toBe(false)
    expect(ranSecond).toBe(true)
  })

  test('scoutSiteDash assigns distinct patterns for miss, false alarm, absent, unknown and unchecked', () => {
    const dashes = new Set([
      scoutSiteDash('Miss'),
      scoutSiteDash('False alarm'),
      scoutSiteDash('Found'),
      scoutSiteDash('Absent'),
      scoutSiteDash('Unknown'),
      scoutSiteDash('Unchecked'),
    ])
    expect(dashes.size).toBe(6)
    const bucketed = buildScoutSitePaths(
      Array.from({ length: 300 }, (_, i) => ({
        sample: `s-${i}`,
        status: i % 2 === 0 ? 'Miss' : 'Found',
        color: i % 2 === 0 ? '#f472b6' : '#fb923c',
        path: `M${i} 0h1`,
      })) as unknown as Parameters<typeof buildScoutSitePaths>[0],
    )
    expect(bucketed.length).toBe(2)
  })
})
