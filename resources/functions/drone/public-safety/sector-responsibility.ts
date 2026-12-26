/**
 * Sector responsibility for a multi-team search.
 *
 * An append-only ledger records who is responsible for searching each sector. A sector has at most
 * one owning team at any time. Ownership only moves when the receiving team accepts an offer, so a
 * handover never leaves a sector ownerless or owned twice. A team that falls out of contact keeps its
 * sectors, shown as out of contact, until the coordinator explicitly revokes them: nothing is
 * reassigned automatically. Search reports accumulate coverage per sector, and the probability of
 * area (POA) follows by Bayes' rule from the original POA and the cumulative probability of
 * detection, POD = 1 - exp(-coverage). A reported find suspends new offers until the coordinator
 * resumes the search after review.
 *
 * Actors are declared identifiers in this decision model. `access/sectors.ts` runs it for signed-in
 * incident members and stores its events; nothing here authenticates people or controls vehicles.
 */
import type { SurveyModel } from '../mapping/planner'
import type { PublicSafetyConfig, PublicSafetyPlan } from './types'
import { planPublicSafetyMission } from './planner'

export interface SectorLedgerConfig {
  incidentId: string
  coordinatorId: string
  sectors: { id: string, poa: number }[]
  teams: { id: string }[]
  contactTimeoutMs: number
  offerTtlMs: number
  maxSectorsPerTeam: number
}

interface EventBase { eventId: string, atMs: number, actor: string }
export type SectorLedgerEvent =
  | EventBase & { kind: 'offer', sectorId: string, teamId: string }
  | EventBase & { kind: 'accept' | 'decline' | 'release' | 'withdraw' | 'revoke', sectorId: string }
  | EventBase & { kind: 'report', sectorId: string, coverage: number }
  | EventBase & { kind: 'find', sectorId: string }
  | EventBase & { kind: 'contact' | 'resume-search' }

export type SectorLedgerResult = { accepted: true, duplicate: boolean } | { accepted: false, reason: string }

export interface SectorView {
  id: string
  initialPoa: number
  poa: number
  coverage: number
  pod: number
  status: 'unassigned' | 'offered' | 'assigned' | 'out-of-contact' | 'find-reported'
  owner: string | null
  offer: { teamId: string, expiresAtMs: number } | null
  revokedFrom: string | null
}

function fail(reason: string): never { throw new RangeError(`Invalid sector ledger: ${reason}`) }
const identifier = (v: unknown) => typeof v === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(v)

export function createSectorLedger(input: SectorLedgerConfig) {
  const config = structuredClone(input)
  if (!identifier(config.incidentId) || !identifier(config.coordinatorId)) fail('identifiers')
  if (!Array.isArray(config.sectors) || config.sectors.length < 1 || config.sectors.length > 64) fail('sectors')
  if (!Array.isArray(config.teams) || config.teams.length > 32) fail('teams')
  const ids = new Set<string>([config.coordinatorId])
  for (const s of config.sectors) { if (!identifier(s.id) || ids.has(s.id) || !Number.isFinite(s.poa) || s.poa < 0 || s.poa > 1) fail('sector'); ids.add(s.id) }
  for (const t of config.teams) { if (!identifier(t.id) || ids.has(t.id)) fail('team'); ids.add(t.id) }
  if (config.sectors.reduce((t, s) => t + s.poa, 0) > 1 + 1e-9) fail('POA above one')
  for (const [k, lo, hi] of [['contactTimeoutMs', 1000, 3600000], ['offerTtlMs', 1000, 3600000], ['maxSectorsPerTeam', 1, 16]] as const)
    if (!Number.isSafeInteger(config[k]) || config[k] < lo || config[k] > hi) fail(k)

  const teams = new Set(config.teams.map(t => t.id))
  const sectors = new Map(config.sectors.map(s => [s.id, { coverage: 0, owner: null as string | null, offer: null as { teamId: string, expiresAtMs: number } | null, find: false, revokedFrom: null as string | null }]))
  const lastContact = new Map<string, number>()
  const log: SectorLedgerEvent[] = []
  const byId = new Map<string, string>()
  let lastMs = -Infinity, findUnderReview = false

  const inContact = (team: string, nowMs: number) => lastContact.has(team) && nowMs - lastContact.get(team)! <= config.contactTimeoutMs
  const owned = (team: string) => [...sectors.values()].filter(s => s.owner === team).length

  function decide(e: SectorLedgerEvent): string | null {
    if (e.kind === 'contact') return teams.has(e.actor) ? null : 'not-a-team'
    if (e.kind === 'resume-search') return e.actor !== config.coordinatorId ? 'coordinator-only' : !findUnderReview ? 'no-find-under-review' : null
    if (!('sectorId' in e)) return 'kind'
    const s = sectors.get(e.sectorId)
    if (!s) return 'unknown-sector'
    const offerLive = s.offer !== null && e.atMs <= s.offer.expiresAtMs
    switch (e.kind) {
      case 'offer':
        if (e.actor !== config.coordinatorId) return 'coordinator-only'
        if (!teams.has(e.teamId)) return 'unknown-team'
        if (findUnderReview) return 'find-under-review'
        if (s.find) return 'find-reported'
        if (offerLive) return 'offer-pending'
        if (s.owner === e.teamId) return 'already-owner'
        return null
      case 'accept':
      case 'decline':
        if (!offerLive || s.offer!.teamId !== e.actor) return 'no-live-offer'
        if (e.kind === 'accept' && findUnderReview) return 'find-under-review'
        if (e.kind === 'accept' && owned(e.actor) >= config.maxSectorsPerTeam) return 'team-at-capacity'
        return null
      case 'withdraw':
        return e.actor !== config.coordinatorId ? 'coordinator-only' : !offerLive ? 'no-live-offer' : null
      case 'release':
      case 'report':
      case 'find':
        if (s.owner !== e.actor) return 'not-owner'
        if (e.kind === 'report' && (typeof e.coverage !== 'number' || !Number.isFinite(e.coverage) || e.coverage < 0 || e.coverage > 10)) return 'coverage'
        return null
      case 'revoke':
        return e.actor !== config.coordinatorId ? 'coordinator-only' : s.owner === null ? 'no-owner' : null
    }
  }

  function apply(event: SectorLedgerEvent): SectorLedgerResult {
    const e = structuredClone(event)
    if (!e || typeof e !== 'object' || typeof e.eventId !== 'string' || e.eventId.length < 1 || e.eventId.length > 96) return { accepted: false, reason: 'event-id' }
    const signature = JSON.stringify(e)
    if (byId.has(e.eventId)) return byId.get(e.eventId) === signature ? { accepted: true, duplicate: true } : { accepted: false, reason: 'event-id-conflict' }
    if (!Number.isSafeInteger(e.atMs) || e.atMs < lastMs) return { accepted: false, reason: 'time-backwards' }
    const reason = decide(e)
    if (reason) return { accepted: false, reason }
    lastMs = e.atMs
    if (teams.has(e.actor)) lastContact.set(e.actor, e.atMs)
    const s = 'sectorId' in e ? sectors.get(e.sectorId)! : null
    switch (e.kind) {
      case 'offer': s!.offer = { teamId: e.teamId, expiresAtMs: e.atMs + config.offerTtlMs }; break
      case 'accept': s!.owner = e.actor; s!.offer = null; s!.revokedFrom = null; break
      case 'decline': case 'withdraw': s!.offer = null; break
      case 'release': s!.owner = null; break
      case 'revoke': s!.revokedFrom = s!.owner; s!.owner = null; s!.offer = null; break
      case 'report': s!.coverage += e.coverage; break
      case 'find': s!.find = true; s!.offer = null; findUnderReview = true; break
      case 'resume-search': findUnderReview = false; for (const x of sectors.values()) x.find = false; break
    }
    log.push(e); byId.set(e.eventId, signature)
    return { accepted: true, duplicate: false }
  }

  function view(nowMs: number) {
    const rows = config.sectors.map(c => {
      const s = sectors.get(c.id)!
      const remaining = Math.exp(-s.coverage)
      const pod = 1 - remaining
      return { c, s, pod, weight: c.poa * remaining }
    })
    const sumPoa = config.sectors.reduce((t, s) => t + s.poa, 0)
    const initialRow = Math.max(0, 1 - sumPoa)
    const denom = rows.reduce((t, r) => t + r.weight, 0) + initialRow
    const pos = Math.min(1, Math.max(0, 1 - denom))
    const sectorViews: SectorView[] = rows.map(({ c, s, pod, weight }) => {
      const offer = s.offer && nowMs <= s.offer.expiresAtMs ? { ...s.offer } : null
      const status: SectorView['status'] = s.find ? 'find-reported' : s.owner ? (inContact(s.owner, nowMs) ? 'assigned' : 'out-of-contact') : offer ? 'offered' : 'unassigned'
      return { id: c.id, initialPoa: c.poa, poa: denom > 0 ? weight / denom : 0, coverage: s.coverage, pod, status, owner: s.owner, offer, revokedFrom: s.revokedFrom }
    })
    return {
      incidentId: config.incidentId,
      atMs: nowMs,
      findUnderReview,
      // Cumulative probability of success, and what remains outside the sectors.
      pos,
      rowPoa: denom > 0 ? initialRow / denom : 0,
      sectors: sectorViews,
      teams: config.teams.map(t => ({ id: t.id, inContact: inContact(t.id, nowMs), sectors: sectorViews.filter(s => s.owner === t.id).map(s => s.id) })),
      unsearched: sectorViews.filter(s => s.coverage === 0).map(s => s.id),
    }
  }

  return { apply, view, events: () => structuredClone(log), config: () => structuredClone(config) }
}

/** Rebuild a ledger from its accepted events; any event that no longer applies is an error. */
export function replaySectorLedger(config: SectorLedgerConfig, events: readonly SectorLedgerEvent[]) {
  const ledger = createSectorLedger(config)
  for (const e of events) { const r = ledger.apply(e); if (!r.accepted) fail(`replay rejected ${e.eventId}: ${r.reason}`) }
  return ledger
}

export type SectorLedgerView = ReturnType<ReturnType<typeof createSectorLedger>['view']>

/**
 * Whether a team may fly collection over a sector now: it must own the sector, be in contact, and
 * no find may be under review. Collection without responsibility is refused rather than tolerated.
 */
export function sectorCollectionAdmission(view: SectorLedgerView, teamId: string, sectorId: string): { admitted: true } | { admitted: false, reason: string } {
  const sector = view.sectors.find(s => s.id === sectorId)
  if (!sector) return { admitted: false, reason: 'unknown-sector' }
  if (view.findUnderReview) return { admitted: false, reason: 'find-under-review' }
  if (sector.owner !== teamId) return { admitted: false, reason: 'not-owner' }
  if (sector.status !== 'assigned') return { admitted: false, reason: sector.status }
  return { admitted: true }
}

/** Plan the owned collection mission for a sector only once the ledger admits the team to it. */
export function planAdmittedSectorMission(view: SectorLedgerView, teamId: string, input: PublicSafetyConfig, model?: SurveyModel): PublicSafetyPlan {
  const admission = sectorCollectionAdmission(view, teamId, input.sectorId)
  if (!admission.admitted) throw new RangeError(`Sector collection not admitted: ${admission.reason}`)
  return planPublicSafetyMission(input, model)
}
