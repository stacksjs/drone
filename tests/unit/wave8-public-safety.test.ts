import { describe, expect, it } from 'bun:test'
import { patrolHttpBoundary } from '../../resources/functions/drone/navigation/review/http'
import { incidentDataExposureBoundary } from '../../resources/functions/drone/public-safety/access/exposure'
import { incidentHttpBoundary } from '../../resources/functions/drone/public-safety/access/http'
import { openIncidentExecution } from '../../resources/functions/drone/public-safety/execution/client'
import { isExecutionDeadlineExpired } from '../../resources/functions/drone/public-safety/execution/stream'
import { associateManagedDownload } from '../../resources/functions/drone/public-safety/managed/download-deadline'

describe('Wave 8 Chunk 10: public safety HTTP boundaries, streams and client guards', () => {
  it('W8-10.3: HEAD response whose managed download deadline expires returns empty body with 404', async () => {
    const req = new Request('http://localhost/api/public-safety/incidents/inc-1/managed', { method: 'HEAD' })
    const res = await incidentHttpBoundary(req, async () => {
      const inner = new Response(null, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } })
      return associateManagedDownload(inner, Date.now() - 1000)
    })
    expect(res).not.toBeNull()
    expect(res!.status).toBe(404)
    expect(await res!.text()).toBe('')
  })

  it('W8-10.6: isExecutionDeadlineExpired fails closed on NaN or malformed availableUntil', () => {
    const future = Date.now() + 60_000
    expect(isExecutionDeadlineExpired(future, 'not-a-date')).toBe(true)
    expect(isExecutionDeadlineExpired(Number.NaN, new Date(future).toISOString())).toBe(true)
    expect(isExecutionDeadlineExpired(future, new Date(future).toISOString())).toBe(false)
    expect(isExecutionDeadlineExpired(Date.now() - 1, new Date(future).toISOString())).toBe(true)
  })

  it('W8-10.7: HTTP boundaries catch malformed request URLs without throwing uncaught TypeError', async () => {
    const badReq = { url: 'not a valid url', method: 'GET', headers: new Headers() } as unknown as Request
    const badHead = { url: 'not a valid url', method: 'HEAD', headers: new Headers() } as unknown as Request

    const r1 = await incidentHttpBoundary(badReq, async () => new Response('ok'))
    expect(r1?.status).toBe(400)
    const r2 = await incidentDataExposureBoundary(badHead, async () => new Response('ok'))
    expect(r2?.status).toBe(404)
    expect(await r2!.text()).toBe('')
    const r3 = await patrolHttpBoundary(badHead, async () => new Response('ok'))
    expect(r3?.status).toBe(400)
    expect(await r3!.text()).toBe('')
  })

  it('W8-10.10: execution client sync does not emit redundant sourceExists publishes and admit surfaces refusal error', async () => {
    let publishes = 0
    const views: { error: string, sourceExists: boolean, busy: boolean }[] = []
    const executionPayload = {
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
      phase: 'completed',
      reason: null,
      producer: 'finished',
      admission: 'unsubmitted',
      availableUntil: new Date(Date.now() + 60_000).toISOString(),
      latestEvent: null,
      completion: { digest: 'a'.repeat(64), byteLength: 128, status: 'completed', reason: null, captures: 1, boardNeutral: true },
    }
    const client = openIncidentExecution({
      endpoint: () => '/api/public-safety/incidents/inc-1/execution',
      request: async () => Response.json(executionPayload),
      refreshWorkspace: async () => {
        // Simulate permission revocation during refreshWorkspace inside admit()
        client.sync({ available: true, canMutate: false, scope: 'scope-1', version: 2, catalogDigests: [] })
      },
    })
    const unsubscribe = client.subscribe(v => {
      publishes++
      views.push({ error: v.error, sourceExists: v.sourceExists, busy: v.busy })
    })
    client.sync({ available: true, canMutate: true, scope: 'scope-1', version: 1, catalogDigests: [] })
    await new Promise(resolve => setTimeout(resolve, 20))
    const ok = await client.admit()
    expect(ok).toBe(false)
    expect(views.at(-1)?.busy).toBe(false)
    expect(views.at(-1)?.error).toContain('Access or execution state changed')
    // Repeated sync with matching catalog digest only publishes once when sourceExists flips false -> true
    const before = publishes
    client.sync({ available: true, canMutate: true, scope: 'scope-1', version: 2, catalogDigests: ['a'.repeat(64)] })
    client.sync({ available: true, canMutate: true, scope: 'scope-1', version: 2, catalogDigests: ['a'.repeat(64)] })
    expect(publishes - before).toBe(1)
    unsubscribe()
    client.close()
  })
})
