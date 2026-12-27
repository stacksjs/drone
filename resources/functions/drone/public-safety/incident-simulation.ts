/**
 * Coordinated multi-team search, simulated sortie by sortie.
 *
 * Each sortie the coordinator allocates search effort over the sectors it may plan
 * (`planSearchSortie`, using the ledger's current POA), offers each chosen sector to the team whose
 * vehicles were assigned, and the team accepts, flies, reports coverage and releases the sector. All
 * responsibility goes through the sector ledger, so handovers between teams happen only by accepted
 * offers.
 *
 * Disruptions are declared per sortie:
 * - contact loss: a team accepts its sectors, then falls silent. Its sectors stay its own and are
 *   held out of planning; nothing is reassigned until the coordinator revokes them. A late report
 *   after revocation is refused.
 * - endurance change: a vehicle's remaining endurance changes, which changes what it can sweep.
 * - boundary change: the coordinator closes sectors that leave the incident boundary.
 * - revoke: an explicit coordinator decision to take a held sector back.
 *
 * Detection is drawn from the reported coverage only, POD = 1 - exp(-coverage), with a seeded random
 * source. A sortie whose report never reaches the ledger counts as no coverage and no detection, which
 * is conservative for POA; a find made while out of contact is outside this model. A detection, true
 * or a declared false alarm, becomes a candidate that suspends new offers until operator review. The
 * review outcome is simulated as correct: true candidates are confirmed and end the search, false
 * alarms are dismissed and the search resumes. A confirmed find is handed to people on the ground:
 * the simulation never follows, tracks or acts on a person.
 */
import { mulberry32 } from '../internal/math'
import type { SearchAssignment, SearchModality, SearchResource, SearchSector } from './search-allocation'
import type { SectorLedgerConfig, SectorLedgerEvent, SectorView } from './sector-responsibility'
import { volumeSignedArea } from '../volumes/geometry'
import { planSearchSortie, searchAllocationLimits } from './search-allocation'
import { createSectorLedger } from './sector-responsibility'

export interface IncidentTeam { id: string, resources: SearchResource[] }

export type IncidentDisruption =
  | { kind: 'contact-loss', teamId: string, atSortie: number }
  | { kind: 'contact-restored', teamId: string, atSortie: number }
  | { kind: 'endurance', resourceId: string, enduranceS: number, atSortie: number }
  | { kind: 'boundary', closeSectorIds: string[], atSortie: number }
  | { kind: 'revoke', sectorId: string, atSortie: number }

export interface IncidentSimulationInput {
  incidentId: string
  coordinatorId: string
  sectors: SearchSector[]
  teams: IncidentTeam[]
  /** Sector that holds the subject, or null for outside every sector. */
  subjectSectorId: string | null
  sortieMs: number
  contactTimeoutMs: number
  maxSorties: number
  /** Chance that a report raises a false candidate, per report. */
  falseAlarmPerReport: number
  seed: number
  disruptions: IncidentDisruption[]
}

export interface IncidentAnnotation {
  sortie: number
  sectorId: string
  teamId: string
  modalities: SearchModality[]
  state: 'candidate' | 'confirmed' | 'dismissed'
  truth: 'subject' | 'false-alarm'
}

export interface IncidentSortieRow {
  sortie: number
  atMs: number
  teamsInContact: string[]
  /** Sectors left out of planning: held by a silent team, or closed. */
  held: { sectorId: string, reason: 'out-of-contact' | 'owned' | 'closed' }[]
  flights: { teamId: string, sectorId: string, resourceIds: string[], modalities: SearchModality[], coverage: number, reported: boolean }[]
  /** Assignments the allocation chose that another team's ownership of the same sector displaced. */
  displaced: string[]
  refused: { eventId: string, reason: string }[]
  pos: number
  rowPoa: number
  sectors: Pick<SectorView, 'id' | 'poa' | 'coverage' | 'status' | 'owner'>[]
}

export interface IncidentSimulation {
  outcome: 'found' | 'sorties-exhausted' | 'nothing-to-plan'
  foundAtSortie: number | null
  rows: IncidentSortieRow[]
  annotations: IncidentAnnotation[]
  /** The ledger's configuration and accepted events, enough to replay it with `replaySectorLedger`. */
  ledger: SectorLedgerConfig
  events: SectorLedgerEvent[]
  pos: number
}

/** A ledger event before the simulation stamps its id and time. */
type UnsentEvent = SectorLedgerEvent extends infer E ? E extends SectorLedgerEvent ? Omit<E, 'eventId' | 'atMs'> : never : never


function fail(reason: string): never { throw new RangeError(`Invalid incident simulation: ${reason}`) }

export function simulateIncidentSearch(input: IncidentSimulationInput): IncidentSimulation {
  const c = structuredClone(input)
  if (!Array.isArray(c.teams) || c.teams.length < 1) fail('teams')
  const resources = c.teams.flatMap(t => t.resources)
  if (resources.length < 1 || resources.length > searchAllocationLimits.resources) fail('resources')
  if (!Number.isSafeInteger(c.sortieMs) || c.sortieMs < 60000 || c.sortieMs > 14_400_000) fail('sortieMs')
  if (!Number.isSafeInteger(c.maxSorties) || c.maxSorties < 1 || c.maxSorties > 64) fail('maxSorties')
  if (!Number.isSafeInteger(c.seed)) fail('seed')
  if (!(c.falseAlarmPerReport >= 0 && c.falseAlarmPerReport < 1)) fail('falseAlarmPerReport')
  if (c.subjectSectorId !== null && !c.sectors.some(s => s.id === c.subjectSectorId)) fail('subjectSectorId')
  const teamOf = new Map(c.teams.flatMap(t => t.resources.map(r => [r.id, t.id] as const)))
  if (teamOf.size !== resources.length) fail('duplicate resource')
  for (const d of c.disruptions) {
    if (!Number.isSafeInteger(d.atSortie) || d.atSortie < 0 || d.atSortie >= c.maxSorties) fail('disruption sortie')
    if ((d.kind === 'contact-loss' || d.kind === 'contact-restored') && !c.teams.some(t => t.id === d.teamId)) fail('disruption team')
    if (d.kind === 'endurance' && (!teamOf.has(d.resourceId) || !Number.isFinite(d.enduranceS) || d.enduranceS < 0 || d.enduranceS > 86400)) fail('disruption resource')
    if (d.kind === 'boundary' && !d.closeSectorIds.every(id => c.sectors.some(s => s.id === id))) fail('disruption sector')
    if (d.kind === 'revoke' && !c.sectors.some(s => s.id === d.sectorId)) fail('disruption sector')
  }

  const ledger = createSectorLedger({
    incidentId: c.incidentId,
    coordinatorId: c.coordinatorId,
    sectors: c.sectors.map(s => ({ id: s.id, poa: s.poa })),
    teams: c.teams.map(t => ({ id: t.id })),
    contactTimeoutMs: c.contactTimeoutMs,
    offerTtlMs: Math.max(1000, Math.floor(c.sortieMs / 4)),
    maxSectorsPerTeam: Math.min(16, Math.max(1, ...c.teams.map(t => t.resources.length))),
  })
  const random = mulberry32(c.seed)
  const areas = new Map(c.sectors.map(s => [s.id, Math.abs(volumeSignedArea(s.polygon))]))
  const endurance = new Map(resources.map(r => [r.id, r.enduranceS]))
  const silent = new Set<string>(), closed = new Set<string>()
  // Coverage a silent team flew but could not report, by team and sector.
  const unreported = new Map<string, { sectorId: string, coverage: number }[]>()
  const rows: IncidentSortieRow[] = [], annotations: IncidentAnnotation[] = []
  let serial = 0, clock = 0, outcome: IncidentSimulation['outcome'] = 'sorties-exhausted', foundAtSortie: number | null = null

  for (let k = 0; k < c.maxSorties && foundAtSortie === null; k++) {
    const t0 = k * c.sortieMs
    const refused: IncidentSortieRow['refused'] = []
    // Events within a step share its time; a later step never sends earlier than the last event.
    const send = (atMs: number, event: UnsentEvent) => {
      clock = Math.max(clock, atMs)
      const e = { ...event, eventId: `e${++serial}`, atMs: clock } as SectorLedgerEvent
      const r = ledger.apply(e)
      if (!r.accepted) refused.push({ eventId: `${e.kind}:${'sectorId' in e ? e.sectorId : e.actor}`, reason: r.reason })
      return r.accepted
    }
    const due = c.disruptions.filter(d => d.atSortie === k)
    for (const d of due) {
      if (d.kind === 'contact-restored') silent.delete(d.teamId)
      if (d.kind === 'endurance') endurance.set(d.resourceId, d.enduranceS)
    }

    // Operator review of the candidate raised last sortie happens before anything else.
    const pending = annotations.find(a => a.state === 'candidate')
    if (pending) {
      if (pending.truth === 'subject') { pending.state = 'confirmed'; foundAtSortie = pending.sortie; outcome = 'found'; break }
      pending.state = 'dismissed'
      send(t0, { kind: 'resume-search', actor: c.coordinatorId })
    }

    for (const team of c.teams) if (!silent.has(team.id)) send(t0 + 1, { kind: 'contact', actor: team.id })
    // A team back in contact sends what it flew while silent; refused if its sector was revoked.
    for (const team of c.teams) {
      if (silent.has(team.id) || !unreported.has(team.id)) continue
      for (const u of unreported.get(team.id)!) {
        let remaining = u.coverage, reported = true
        if (remaining === 0) reported = send(t0 + 2, { kind: 'report', actor: team.id, sectorId: u.sectorId, coverage: 0 })
        else {
          while (remaining > 0 && reported) {
            const chunk = Math.min(10, remaining)
            reported = send(t0 + 2, { kind: 'report', actor: team.id, sectorId: u.sectorId, coverage: chunk })
            remaining = Math.max(0, remaining - chunk)
          }
        }
        if (reported) send(t0 + 2, { kind: 'release', actor: team.id, sectorId: u.sectorId })
      }
      unreported.delete(team.id)
    }
    for (const d of due) {
      if (d.kind === 'boundary') for (const id of d.closeSectorIds) { closed.add(id); if (ledger.view(t0 + 3).sectors.find(s => s.id === id)!.owner) send(t0 + 3, { kind: 'revoke', actor: c.coordinatorId, sectorId: id }) }
      if (d.kind === 'revoke') send(t0 + 3, { kind: 'revoke', actor: c.coordinatorId, sectorId: d.sectorId })
    }

    const before = ledger.view(t0 + 4)
    const held: IncidentSortieRow['held'] = []
    for (const s of before.sectors) {
      if (closed.has(s.id)) held.push({ sectorId: s.id, reason: 'closed' })
      else if (s.owner) held.push({ sectorId: s.id, reason: s.status === 'out-of-contact' ? 'out-of-contact' : 'owned' })
    }
    const heldIds = new Set(held.map(h => h.sectorId))
    const plannable = c.sectors.filter(s => !heldIds.has(s.id)).map(s => ({ ...s, poa: before.sectors.find(v => v.id === s.id)!.poa }))
    const available = resources.filter(r => !silent.has(teamOf.get(r.id)!) && endurance.get(r.id)! >= 1).map(r => ({ ...r, enduranceS: endurance.get(r.id)! }))
    const flights: IncidentSortieRow['flights'] = [], displaced: string[] = []

    // One owner per sector: where the allocation puts vehicles of several teams on one sector, the team
    // with the most swept area takes it and the other vehicles are allocated again over the sectors
    // still free. Repeated passes are not jointly optimal, but no vehicle stays home while it could
    // add coverage somewhere free.
    const swept = (list: SearchAssignment[]) => list.reduce((t, a) => t + a.sweptAreaM2, 0)
    let pool = available, free = plannable
    for (let pass = 0; pass < searchAllocationLimits.resources && pool.length > 0 && free.length > 0 && !before.findUnderReview; pass++) {
      const sortie = planSearchSortie(free, pool)
      const bySector = new Map<string, Map<string, SearchAssignment[]>>()
      for (const a of sortie.assignments) {
        const team = teamOf.get(a.resourceId)!
        const teams = bySector.get(a.sectorId) ?? new Map<string, SearchAssignment[]>()
        teams.set(team, [...(teams.get(team) ?? []), a]); bySector.set(a.sectorId, teams)
      }
      const again = new Set<string>(), taken = new Set<string>()
      for (const [sectorId, teams] of bySector) {
        const ranked = [...teams].sort((x, y) => swept(y[1]) - swept(x[1]) || x[0].localeCompare(y[0]))
        for (const [, list] of ranked.slice(1)) for (const x of list) again.add(x.resourceId)
        const [teamId, list] = ranked[0]!
        taken.add(sectorId)
        if (!send(t0 + 5, { kind: 'offer', actor: c.coordinatorId, sectorId, teamId })) continue
        if (!send(t0 + 6, { kind: 'accept', actor: teamId, sectorId })) continue
        const coverage = swept(list) / areas.get(sectorId)!
        const modalities = [...new Set(list.map(x => resources.find(r => r.id === x.resourceId)!.modality))].sort()
        flights.push({ teamId, sectorId, resourceIds: list.map(x => x.resourceId).sort(), modalities, coverage, reported: false })
      }
      pool = pool.filter(r => again.has(r.id))
      free = free.filter(s => !taken.has(s.id))
    }
    displaced.push(...pool.map(r => r.id))

    // Teams that lose contact this sortie fall silent after accepting: their flights are not reported.
    const lostNow = new Set(due.filter(d => d.kind === 'contact-loss').map(d => (d as { teamId: string }).teamId))
    const reportAt = t0 + c.sortieMs - 10
    for (const f of flights) {
      if (lostNow.has(f.teamId) || silent.has(f.teamId)) {
        unreported.set(f.teamId, [...(unreported.get(f.teamId) ?? []), { sectorId: f.sectorId, coverage: f.coverage }])
        continue
      }
      let remaining = f.coverage, reported = true
      if (remaining === 0) reported = send(reportAt, { kind: 'report', actor: f.teamId, sectorId: f.sectorId, coverage: 0 })
      else {
        while (remaining > 0 && reported) {
          const chunk = Math.min(10, remaining)
          reported = send(reportAt, { kind: 'report', actor: f.teamId, sectorId: f.sectorId, coverage: chunk })
          remaining = Math.max(0, remaining - chunk)
        }
      }
      f.reported = reported
      if (f.reported) {
        // Draw both outcomes every report so the random sequence does not depend on where the subject is.
        const detect = random(), falseAlarm = random()
        const truth = f.sectorId === c.subjectSectorId && detect < 1 - Math.exp(-f.coverage) ? 'subject' : falseAlarm < c.falseAlarmPerReport ? 'false-alarm' : null
        if (truth && !annotations.some(a => a.state === 'candidate')) {
          send(reportAt + 1, { kind: 'find', actor: f.teamId, sectorId: f.sectorId })
          annotations.push({ sortie: k, sectorId: f.sectorId, teamId: f.teamId, modalities: f.modalities, state: 'candidate', truth })
        }
      }
      send(reportAt + 2, { kind: 'release', actor: f.teamId, sectorId: f.sectorId })
    }

    for (const team of lostNow) silent.add(team)
    const after = ledger.view(t0 + c.sortieMs - 1)
    rows.push({
      sortie: k,
      atMs: t0,
      teamsInContact: c.teams.filter(t => !silent.has(t.id)).map(t => t.id),
      held,
      flights,
      displaced: displaced.sort(),
      refused,
      pos: after.pos,
      rowPoa: after.rowPoa,
      sectors: after.sectors.map(s => ({ id: s.id, poa: s.poa, coverage: s.coverage, status: s.status, owner: s.owner })),
    })
    // Nothing can change any more: no flight, no candidate to review and no disruption still to come.
    if (flights.length === 0 && (plannable.length === 0 || available.length === 0) && !annotations.some(a => a.state === 'candidate') && !c.disruptions.some(d => d.atSortie > k) && unreported.size === 0) { outcome = 'nothing-to-plan'; break }
  }
  // A candidate raised on the last sortie is still reviewed.
  const last = annotations.find(a => a.state === 'candidate')
  if (last) {
    if (last.truth === 'subject') { last.state = 'confirmed'; foundAtSortie = last.sortie; outcome = 'found' }
    else last.state = 'dismissed'
  }
  return { outcome, foundAtSortie, rows, annotations, ledger: ledger.config(), events: ledger.events(), pos: rows.at(-1)?.pos ?? 0 }
}
