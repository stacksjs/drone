import { describe, expect, test } from 'bun:test'
import type { SearchResource, SearchSector } from '../../resources/functions/drone/public-safety/search-allocation'
import type { SectorLedgerConfig, SectorLedgerEvent } from '../../resources/functions/drone/public-safety/sector-responsibility'
import { planSearchSortie, updateSearchPoa } from '../../resources/functions/drone/public-safety/search-allocation'
import { examplePublicSafetyConfig } from '../../resources/functions/drone/public-safety/fixtures'
import { createSectorLedger, planAdmittedSectorMission, replaySectorLedger, sectorCollectionAdmission } from '../../resources/functions/drone/public-safety/sector-responsibility'

const square = (n: number, e: number, size: number): [number, number][] => [[n, e], [n + size, e], [n + size, e + size], [n, e + size]]
const open = { visible: 1, thermal: 1 }
const sectors: SearchSector[] = [
  { id: 'river-bank', polygon: square(0, 0, 300), poa: 0.4, condition: open },
  { id: 'forest', polygon: square(0, 300, 300), poa: 0.35, condition: { visible: 0.2, thermal: 0.6 } },
  { id: 'meadow', polygon: square(300, 0, 300), poa: 0.15, condition: open },
]
const drone = (id: string, modality: 'visible' | 'thermal'): SearchResource => ({ id, modality, sweepWidthM: 30, speedMps: 8, enduranceS: 1200, baseM: [-50, -50] })
const config: SectorLedgerConfig = {
  incidentId: 'incident-1',
  coordinatorId: 'coordinator',
  sectors: sectors.map(s => ({ id: s.id, poa: s.poa })),
  teams: [{ id: 'quad-visible' }, { id: 'quad-thermal' }, { id: 'ground-team' }],
  contactTimeoutMs: 60000,
  offerTtlMs: 120000,
  maxSectorsPerTeam: 1,
}

function run(ledger: ReturnType<typeof createSectorLedger>, events: SectorLedgerEvent[]) {
  for (const e of events) {
    const r = ledger.apply(e)
    if (!r.accepted) throw new Error(`${e.eventId} rejected: ${r.reason}`)
    // At every step a sector has at most one owner and a team holds at most its capacity.
    const v = ledger.view(e.atMs)
    for (const t of v.teams) expect(t.sectors.length).toBeLessThanOrEqual(config.maxSectorsPerTeam)
  }
}

describe('sector responsibility', () => {
  test('planned sorties become sectors only after each team accepts, and reports move POA by Bayes', () => {
    const ledger = createSectorLedger(config)
    const sortie = planSearchSortie(sectors, [drone('quad-visible', 'visible'), drone('quad-thermal', 'thermal')])
    let t = 0, n = 0
    // Remove the generated fields from each variant so offer and report retain their required data.
    type Unstamped<T> = T extends SectorLedgerEvent ? Omit<T, 'eventId' | 'atMs'> : never
    const ev = (e: Unstamped<SectorLedgerEvent>): SectorLedgerEvent => ({ ...e, eventId: `e${++n}`, atMs: (t += 1000) })
    run(ledger, sortie.assignments.map(a => ev({ kind: 'offer', actor: 'coordinator', sectorId: a.sectorId, teamId: a.resourceId })))
    // Offered is not assigned: nobody is responsible until they accept.
    expect(ledger.view(t).sectors.map(s => s.status)).toEqual(['offered', 'offered', 'unassigned'])
    run(ledger, sortie.assignments.map(a => ev({ kind: 'accept', actor: a.resourceId, sectorId: a.sectorId })))
    expect(ledger.view(t).teams.map(x => x.sectors)).toEqual([['river-bank'], ['forest'], []])
    // Each team reports the coverage it actually flew: here what the plan predicted.
    const coverage = Object.fromEntries(sortie.sectors.map(s => [s.id, s.coverage]))
    run(ledger, sortie.assignments.map(a => ev({ kind: 'report', actor: a.resourceId, sectorId: a.sectorId, coverage: coverage[a.sectorId]! })))
    const after = ledger.view(t)
    expect(after.pos).toBeCloseTo(sortie.pos, 12)
    const bayes = updateSearchPoa(config.sectors, sortie)
    after.sectors.forEach((s, i) => expect(s.poa).toBeCloseTo(bayes[i]!.poa, 12))
    expect(after.unsearched).toEqual(['meadow'])
    // A second report on the same sector adds coverage; the closed form equals two Bayes steps.
    run(ledger, [ev({ kind: 'report', actor: 'quad-visible', sectorId: 'river-bank', coverage: 0.5 })])
    const second = updateSearchPoa(bayes, { sectors: bayes.map(s => ({ id: s.id, pod: s.id === 'river-bank' ? 1 - Math.exp(-0.5) : 0 })) } as never)
    ledger.view(t).sectors.forEach((s, i) => expect(s.poa).toBeCloseTo(second[i]!.poa, 12))
    // Replaying the accepted events rebuilds the same state.
    expect(replaySectorLedger(config, ledger.events()).view(t)).toEqual(ledger.view(t))
  })

  test('a handover keeps the sector owned throughout and moves only on acceptance', () => {
    const ledger = createSectorLedger(config)
    run(ledger, [
      { eventId: 'a', atMs: 1000, kind: 'offer', actor: 'coordinator', sectorId: 'meadow', teamId: 'quad-visible' },
      { eventId: 'b', atMs: 2000, kind: 'accept', actor: 'quad-visible', sectorId: 'meadow' },
      { eventId: 'c', atMs: 3000, kind: 'offer', actor: 'coordinator', sectorId: 'meadow', teamId: 'ground-team' },
    ])
    expect(ledger.view(3000).sectors[2]).toMatchObject({ owner: 'quad-visible', status: 'assigned', offer: { teamId: 'ground-team' } })
    // The outgoing team still reports during the offer; the recipient cannot.
    expect(ledger.apply({ eventId: 'd', atMs: 4000, kind: 'report', actor: 'ground-team', sectorId: 'meadow', coverage: 1 })).toEqual({ accepted: false, reason: 'not-owner' })
    run(ledger, [{ eventId: 'e', atMs: 5000, kind: 'report', actor: 'quad-visible', sectorId: 'meadow', coverage: 0.3 }])
    run(ledger, [{ eventId: 'f', atMs: 6000, kind: 'accept', actor: 'ground-team', sectorId: 'meadow' }])
    const v = ledger.view(6000)
    expect(v.sectors[2]).toMatchObject({ owner: 'ground-team', status: 'assigned', offer: null, coverage: 0.3 })
    expect(v.teams.find(t => t.id === 'quad-visible')!.sectors).toEqual([])
    // A declined or expired offer leaves the owner in place.
    run(ledger, [{ eventId: 'g', atMs: 7000, kind: 'offer', actor: 'coordinator', sectorId: 'meadow', teamId: 'quad-thermal' }])
    expect(ledger.apply({ eventId: 'h', atMs: 7000 + 120001, kind: 'accept', actor: 'quad-thermal', sectorId: 'meadow' })).toEqual({ accepted: false, reason: 'no-live-offer' })
    expect(ledger.view(7000 + 120001).sectors[2]!.owner).toBe('ground-team')
  })

  test('a team out of contact keeps its sector until the coordinator revokes it', () => {
    const ledger = createSectorLedger(config)
    run(ledger, [
      { eventId: 'a', atMs: 1000, kind: 'offer', actor: 'coordinator', sectorId: 'forest', teamId: 'quad-thermal' },
      { eventId: 'b', atMs: 2000, kind: 'accept', actor: 'quad-thermal', sectorId: 'forest' },
      { eventId: 'c', atMs: 30000, kind: 'report', actor: 'quad-thermal', sectorId: 'forest', coverage: 0.4 },
    ])
    expect(ledger.view(90000).sectors[1]).toMatchObject({ status: 'assigned', owner: 'quad-thermal' })
    // 60 s after its last message the team is out of contact: the sector is flagged, not reassigned.
    const silent = ledger.view(90001)
    expect(silent.sectors[1]).toMatchObject({ status: 'out-of-contact', owner: 'quad-thermal' })
    expect(silent.teams.find(t => t.id === 'quad-thermal')!.inContact).toBe(false)
    // A team cannot take over by itself; the coordinator decides.
    expect(ledger.apply({ eventId: 'd', atMs: 95000, kind: 'revoke', actor: 'ground-team', sectorId: 'forest' })).toEqual({ accepted: false, reason: 'coordinator-only' })
    run(ledger, [{ eventId: 'e', atMs: 96000, kind: 'revoke', actor: 'coordinator', sectorId: 'forest' }])
    expect(ledger.view(96000).sectors[1]).toMatchObject({ status: 'unassigned', owner: null, revokedFrom: 'quad-thermal', coverage: 0.4 })
    // A late report from the revoked team is refused; its earlier coverage is kept.
    expect(ledger.apply({ eventId: 'f', atMs: 97000, kind: 'report', actor: 'quad-thermal', sectorId: 'forest', coverage: 1 })).toEqual({ accepted: false, reason: 'not-owner' })
  })

  test('a reported find suspends new assignments until the coordinator resumes the search', () => {
    const ledger = createSectorLedger(config)
    run(ledger, [
      { eventId: 'a', atMs: 1000, kind: 'offer', actor: 'coordinator', sectorId: 'river-bank', teamId: 'quad-visible' },
      { eventId: 'b', atMs: 1500, kind: 'offer', actor: 'coordinator', sectorId: 'meadow', teamId: 'ground-team' },
      { eventId: 'c', atMs: 2000, kind: 'accept', actor: 'quad-visible', sectorId: 'river-bank' },
      { eventId: 'd', atMs: 3000, kind: 'find', actor: 'quad-visible', sectorId: 'river-bank' },
    ])
    const v = ledger.view(3000)
    expect(v.findUnderReview).toBe(true)
    expect(v.sectors[0]!.status).toBe('find-reported')
    // A find does not change probabilities by itself; that is for the reviewers.
    expect(v.sectors[0]!.poa).toBeCloseTo(0.4, 12)
    expect(ledger.apply({ eventId: 'e', atMs: 4000, kind: 'accept', actor: 'ground-team', sectorId: 'meadow' })).toEqual({ accepted: false, reason: 'find-under-review' })
    expect(ledger.apply({ eventId: 'f', atMs: 4000, kind: 'offer', actor: 'coordinator', sectorId: 'forest', teamId: 'quad-thermal' })).toEqual({ accepted: false, reason: 'find-under-review' })
    run(ledger, [{ eventId: 'g', atMs: 5000, kind: 'resume-search', actor: 'coordinator' }])
    expect(ledger.view(5000).sectors[0]).toMatchObject({ status: 'assigned', owner: 'quad-visible' })
    run(ledger, [{ eventId: 'h', atMs: 6000, kind: 'accept', actor: 'ground-team', sectorId: 'meadow' }])
  })

  test('events are idempotent by id, time only moves forward and invalid boards are refused', () => {
    const ledger = createSectorLedger(config)
    const offer: SectorLedgerEvent = { eventId: 'a', atMs: 1000, kind: 'offer', actor: 'coordinator', sectorId: 'meadow', teamId: 'ground-team' }
    expect(ledger.apply(offer)).toEqual({ accepted: true, duplicate: false })
    expect(ledger.apply(offer)).toEqual({ accepted: true, duplicate: true })
    expect(ledger.apply({ ...offer, teamId: 'quad-thermal' })).toEqual({ accepted: false, reason: 'event-id-conflict' })
    expect(ledger.apply({ eventId: 'b', atMs: 999, kind: 'contact', actor: 'ground-team' })).toEqual({ accepted: false, reason: 'time-backwards' })
    expect(ledger.apply({ eventId: 'c', atMs: 1001, kind: 'offer', actor: 'quad-visible', sectorId: 'forest', teamId: 'quad-visible' })).toEqual({ accepted: false, reason: 'coordinator-only' })
    expect(ledger.apply({ eventId: 'd', atMs: 1002, kind: 'offer', actor: 'coordinator', sectorId: 'meadow', teamId: 'quad-visible' })).toEqual({ accepted: false, reason: 'offer-pending' })
    expect(ledger.apply({ eventId: 'e', atMs: 1003, kind: 'accept', actor: 'quad-visible', sectorId: 'meadow' })).toEqual({ accepted: false, reason: 'no-live-offer' })
    expect(ledger.apply({ eventId: 'f', atMs: 1004, kind: 'offer', actor: 'coordinator', sectorId: 'lake', teamId: 'quad-visible' })).toEqual({ accepted: false, reason: 'unknown-sector' })
    // Capacity: one sector per team.
    ledger.apply({ eventId: 'g', atMs: 1005, kind: 'accept', actor: 'ground-team', sectorId: 'meadow' })
    ledger.apply({ eventId: 'h', atMs: 1006, kind: 'offer', actor: 'coordinator', sectorId: 'forest', teamId: 'ground-team' })
    expect(ledger.apply({ eventId: 'i', atMs: 1007, kind: 'accept', actor: 'ground-team', sectorId: 'forest' })).toEqual({ accepted: false, reason: 'team-at-capacity' })
    expect(() => createSectorLedger({ ...config, sectors: [{ id: 'a', poa: 0.7 }, { id: 'b', poa: 0.6 }] })).toThrow('POA above one')
    expect(() => createSectorLedger({ ...config, teams: [{ id: 'coordinator' }] })).toThrow('team')
    expect(() => replaySectorLedger(config, [{ eventId: 'x', atMs: 1, kind: 'accept', actor: 'ground-team', sectorId: 'meadow' }])).toThrow('replay rejected x: no-live-offer')
  })

  test('collection over a sector is planned only for its owner, in contact and with no find under review', () => {
    const board = { ...config, sectors: [{ id: 'sector-1', poa: 0.6 }, { id: 'sector-2', poa: 0.3 }] }
    const ledger = createSectorLedger(board)
    const input = examplePublicSafetyConfig()
    expect(sectorCollectionAdmission(ledger.view(0), 'quad-visible', 'sector-1')).toEqual({ admitted: false, reason: 'not-owner' })
    expect(() => planAdmittedSectorMission(ledger.view(0), 'quad-visible', input)).toThrow('Sector collection not admitted: not-owner')
    run(ledger, [
      { eventId: 'a', atMs: 1000, kind: 'offer', actor: 'coordinator', sectorId: 'sector-1', teamId: 'quad-visible' },
      { eventId: 'b', atMs: 2000, kind: 'accept', actor: 'quad-visible', sectorId: 'sector-1' },
    ])
    expect(planAdmittedSectorMission(ledger.view(2000), 'quad-visible', input).sectorId).toBe('sector-1')
    expect(sectorCollectionAdmission(ledger.view(2000), 'quad-thermal', 'sector-1')).toEqual({ admitted: false, reason: 'not-owner' })
    expect(sectorCollectionAdmission(ledger.view(2000), 'quad-visible', 'sector-9')).toEqual({ admitted: false, reason: 'unknown-sector' })
    expect(sectorCollectionAdmission(ledger.view(62001), 'quad-visible', 'sector-1')).toEqual({ admitted: false, reason: 'out-of-contact' })
    run(ledger, [{ eventId: 'c', atMs: 3000, kind: 'find', actor: 'quad-visible', sectorId: 'sector-1' }])
    expect(sectorCollectionAdmission(ledger.view(3000), 'quad-visible', 'sector-1')).toEqual({ admitted: false, reason: 'find-under-review' })
  })
})
