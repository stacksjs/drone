import { describe, expect, test } from 'bun:test'
import type { IncidentSimulation } from '../../resources/functions/drone/public-safety/incident-simulation'
import { simulateIncidentSearch } from '../../resources/functions/drone/public-safety/incident-simulation'
import { replaySectorLedger } from '../../resources/functions/drone/public-safety/sector-responsibility'
import { incidentScenario } from '../fixtures/public-safety/incident'

const flown = (r: IncidentSimulation, sectorId: string) => r.rows.flatMap(row => row.flights.filter(f => f.sectorId === sectorId).map(f => ({ sortie: row.sortie, ...f })))

function checkResponsibility(r: IncidentSimulation) {
  // Every report and find comes from the team that accepted that sector and still owns it.
  const owner = new Map<string, string | null>()
  for (const e of r.events) {
    if (e.kind === 'accept') { expect(owner.get(e.sectorId) ?? null).toBeNull(); owner.set(e.sectorId, e.actor) }
    if (e.kind === 'release' || e.kind === 'revoke') owner.set(e.sectorId, null)
    if (e.kind === 'report' || e.kind === 'find') expect(owner.get(e.sectorId)).toBe(e.actor)
  }
  // Each sortie flies a sector for one team at most, and the ledger replays to the same state.
  for (const row of r.rows) expect(new Set(row.flights.map(f => f.sectorId)).size).toBe(row.flights.length)
  const replay = replaySectorLedger(r.ledger, r.events).view(r.events.at(-1)!.atMs)
  expect(replay.pos).toBeCloseTo(r.pos, 12)
}

describe('coordinated incident search', () => {
  test('allocates both teams by accepted offers and ends on a reviewed find', () => {
    const r = simulateIncidentSearch(incidentScenario())
    checkResponsibility(r)
    expect(r.outcome).toBe('found')
    expect(r.annotations.filter(a => a.state === 'confirmed')).toEqual([expect.objectContaining({ sectorId: 'forest', truth: 'subject', modalities: ['thermal'] })])
    // Both teams fly in the first sortie, with no vehicle left home.
    expect(new Set(r.rows[0]!.flights.map(f => f.teamId))).toEqual(new Set(['team-north', 'team-south']))
    expect(r.rows[0]!.displaced).toEqual([])
    // The search stops at the find: nothing is offered after it.
    const find = r.events.findIndex(e => e.kind === 'find')
    expect(r.events.slice(find).some(e => e.kind === 'offer')).toBe(false)
  })

  test('holds a silent team\'s sectors without reassigning them', () => {
    const r = simulateIncidentSearch(incidentScenario({ subjectSectorId: null, maxSorties: 5, disruptions: [{ kind: 'contact-loss', teamId: 'team-north', atSortie: 1 }] }))
    checkResponsibility(r)
    const lost = r.rows[1]!.flights.filter(f => f.teamId === 'team-north')
    expect(lost.length).toBeGreaterThan(0)
    expect(lost.every(f => !f.reported)).toBe(true)
    for (const { sectorId } of lost) {
      // Nobody else flies it, its coverage stays at what was reported before the loss, and it turns out of contact.
      expect(flown(r, sectorId).filter(f => f.sortie > 1)).toEqual([])
      expect(r.rows.at(-1)!.sectors.find(s => s.id === sectorId)).toMatchObject({ owner: 'team-north', status: 'out-of-contact', coverage: r.rows[0]!.sectors.find(s => s.id === sectorId)!.coverage })
    }
    expect(r.rows[2]!.held.map(h => h.reason)).toEqual(lost.map(() => 'owned'))
    expect(r.rows[3]!.held.map(h => h.reason)).toEqual(lost.map(() => 'out-of-contact'))
  })

  test('reassigns a held sector only after the coordinator revokes it, and refuses the late report', () => {
    const r = simulateIncidentSearch(incidentScenario({ subjectSectorId: null, maxSorties: 6, disruptions: [{ kind: 'contact-loss', teamId: 'team-north', atSortie: 1 }, { kind: 'revoke', sectorId: 'river-bank', atSortie: 3 }, { kind: 'contact-restored', teamId: 'team-north', atSortie: 4 }] }))
    checkResponsibility(r)
    expect(flown(r, 'river-bank').map(f => [f.sortie, f.teamId])).toEqual([[0, 'team-north'], [1, 'team-north'], [3, 'team-south'], [4, 'team-north'], [5, 'team-north']])
    expect(r.rows[4]!.refused).toEqual([{ eventId: 'report:river-bank', reason: 'not-owner' }])
    // The forest was never revoked, so north's late report there counts and frees it.
    const forest = r.events.filter(e => e.kind === 'report' && e.sectorId === 'forest' && e.actor === 'team-north')
    expect(forest.length).toBe(3)
    expect(r.rows[4]!.flights.find(f => f.sectorId === 'forest')!.teamId).toBe('team-south')
  })

  test('reallocates when a vehicle\'s endurance drops, and drops closed sectors', () => {
    const base = simulateIncidentSearch(incidentScenario({ subjectSectorId: null, maxSorties: 3 }))
    const r = simulateIncidentSearch(incidentScenario({ subjectSectorId: null, maxSorties: 3, disruptions: [{ kind: 'endurance', resourceId: 'north-thermal', enduranceS: 450, atSortie: 1 }] }))
    checkResponsibility(r)
    const on = (x: IncidentSimulation, sortie: number, resource: string) => x.rows[sortie]!.flights.find(f => f.resourceIds.includes(resource))!
    // The full-endurance thermal takes over the forest; the reduced one sweeps the ridge with the track
    // left after its round trip to the ridge centroid.
    expect(on(base, 1, 'north-thermal').sectorId).toBe('forest')
    expect(on(r, 1, 'south-thermal').sectorId).toBe('forest')
    expect(on(r, 1, 'north-thermal').sectorId).toBe('ridge')
    const transitM = 2 * Math.hypot(600 + 50, 600 + 50)
    expect(on(r, 1, 'north-thermal').coverage).toBeCloseTo(on(base, 1, 'south-thermal').coverage * (8 * 450 - transitM) / (8 * 900 - transitM), 12)
    expect(r.pos).toBeLessThan(base.pos)

    const closed = simulateIncidentSearch(incidentScenario({ subjectSectorId: null, maxSorties: 3, disruptions: [{ kind: 'boundary', closeSectorIds: ['ridge'], atSortie: 1 }] }))
    checkResponsibility(closed)
    expect(flown(closed, 'ridge').map(f => f.sortie)).toEqual([0])
    expect(closed.rows[1]!.held).toEqual([{ sectorId: 'ridge', reason: 'closed' }])
  })

  test('false candidates are dismissed on review and the search resumes', () => {
    const r = simulateIncidentSearch(incidentScenario({ subjectSectorId: null, falseAlarmPerReport: 0.3, maxSorties: 4 }))
    checkResponsibility(r)
    expect(r.annotations.length).toBeGreaterThan(0)
    expect(r.annotations.every(a => a.state === 'dismissed' && a.truth === 'false-alarm')).toBe(true)
    // Each dismissed candidate is followed by an explicit resume before the next offer.
    for (const a of r.annotations.filter(x => x.sortie < 3)) {
      const next = r.events.filter(e => e.atMs >= (a.sortie + 1) * 1200000)
      expect(next.findIndex(e => e.kind === 'resume-search')).toBeLessThan(next.findIndex(e => e.kind === 'offer'))
    }
    expect(r.outcome).toBe('sorties-exhausted')
  })

  test('finds the subject as often as the ledger\'s probability of success says', () => {
    const sorties = 3
    const expected = simulateIncidentSearch(incidentScenario({ subjectSectorId: null, maxSorties: sorties })).pos
    const scenario = incidentScenario()
    let state = 7, found = 0
    const trials = 3000
    for (let i = 0; i < trials; i++) {
      state = (state * 1103515245 + 12345) % 2147483648
      let u = state / 2147483648, subject: string | null = null
      for (const s of scenario.sectors) { if (u < s.poa) { subject = s.id; break } u -= s.poa }
      if (simulateIncidentSearch(incidentScenario({ subjectSectorId: subject, maxSorties: sorties, seed: i + 1 })).outcome === 'found') found++
    }
    expect(Math.abs(found / trials - expected)).toBeLessThan(0.03)
  })
})
