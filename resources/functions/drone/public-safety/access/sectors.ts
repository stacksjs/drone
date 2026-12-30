import type { TransactionHandle } from '@stacksjs/orm'
import type { SectorLedgerEvent } from '../sector-responsibility'
import type { HandoverReader } from './handover-policy'
import type { IncidentMemberRow, IncidentRow } from './policy'
import type { IncidentAuditAction } from './types'
import type { SectorAccess } from './sector-policy'
import type { SectorBoard, SectorCommandInput, SectorCommandKind, SectorHolder, SectorOpenInput, SectorReceipt, SectorRow } from './sector-types'
import { types } from 'node:util'
import { asRow, asRows, lockRow, writeTransaction } from '@stacksjs/database/runtime'
import { transaction } from '@stacksjs/orm'
import { createSectorLedger, sectorCollectionAdmission } from '../sector-responsibility'
import { associateIncidentDeadline, assertIncidentDeadline, checkedIncidentResult, minDeadline } from './deadline'
import { PublicSafetyAccessError } from './errors'
import { handoverInteger, handoverPlain, handoverUuid, hashHandover } from './handover-ledger'
import { activeMember, isCoordinator, requireHandoverHuman } from './handover-policy'
import { advance } from './mutations'
import { activeFlagValue, assertIncidentPayload } from './policy'
import { authorizePublicSafetySector, requireSectorAccess } from './sector-policy'
import { sectorCommands, sectorProfile } from './sector-types'

const table = 'public_safety_audits', openedAction = 'sector-board-opened', changedAction = 'sector-board-changed'
/** Check-ins and reports stop first, so a coordinator can still withdraw, revoke or resume. */
export const sectorEventLimits = Object.freeze({ routine: 900, total: 1000, generations: 32 })
const coordinatorKinds: readonly SectorCommandKind[] = ['offer', 'withdraw', 'revoke', 'resume-search']
function conflict(message = 'Sector responsibility has changed'): never { throw new PublicSafetyAccessError(409, message) }
function invalid(message: string): never { throw new PublicSafetyAccessError(422, message) }

interface SectorAuditRow { sequence: number, actor_id: number, action: string, target_user_id: number | null, at_iso: string, request_id: string, request_digest: string, details_json: string }
interface OpenFacts { profile: typeof sectorProfile, kind: 'open', configDigest: string, contactTimeoutMs: number, offerTtlMs: number, maxSectorsPerMember: number, chances: number[] }
interface ChangeFacts { profile: typeof sectorProfile, kind: SectorCommandKind, sector: number | null, generation: number | null, coverage: number | null }

/** One membership generation. Revoking or regranting a member starts another, which inherits nothing. */
const generation = (userId: number, version: number) => `member-${userId}-v${version}`
function parseGeneration(value: string): { userId: number, version: number } {
  const match = /^member-(\d+)-v(\d+)$/.exec(value)
  return match ? { userId: Number(match[1]), version: Number(match[2]) } : conflict('Stored sector responsibility is unavailable')
}
const sectorName = (index: number) => `sector-${index}`
function sectorIds(incident: IncidentRow): string[] {
  return (JSON.parse(incident.config_json!) as { sectors: { id: string }[] }).sectors.map(sector => sector.id)
}

function openInput(input: unknown): SectorOpenInput {
  const body = handoverPlain(input, ['requestId', 'chances', 'contactTimeoutSeconds', 'offerSeconds', 'maxSectorsPerMember'])
  handoverUuid(body.requestId)
  if (types.isProxy(body.chances) || !Array.isArray(body.chances) || body.chances.length < 1 || body.chances.length > 8) invalid('Invalid sector chances')
  const chances = Array.from(body.chances as unknown[], (raw) => {
    const entry = handoverPlain(raw, ['sectorId', 'chance'])
    if (typeof entry.sectorId !== 'string' || typeof entry.chance !== 'number' || !(entry.chance >= 0 && entry.chance <= 1)) invalid('Invalid sector chances')
    return { sectorId: entry.sectorId, chance: entry.chance }
  })
  if (chances.reduce((sum, entry) => sum + entry.chance, 0) > 1 + 1e-9) invalid('Sector chances exceed one')
  return { requestId: body.requestId, chances, contactTimeoutSeconds: handoverInteger(body.contactTimeoutSeconds, 60, 3600), offerSeconds: handoverInteger(body.offerSeconds, 30, 1800), maxSectorsPerMember: handoverInteger(body.maxSectorsPerMember, 1, 8) }
}
function commandInput(input: unknown): SectorCommandInput {
  const kind = input && typeof input === 'object' && !types.isProxy(input) ? Object.getOwnPropertyDescriptor(input, 'kind')?.value as SectorCommandKind : undefined
  if (!kind || !sectorCommands.includes(kind)) invalid('Invalid sector command')
  const names = kind === 'contact' ? [] : kind === 'resume-search' ? ['basis'] : ['sectorId', 'basis', ...(kind === 'offer' ? ['recipientUserId', 'recipientMembershipVersion'] : kind === 'report' ? ['coverage'] : [])]
  const body = handoverPlain(input, ['requestId', 'kind', ...names])
  handoverUuid(body.requestId)
  if (names.includes('sectorId') && typeof body.sectorId !== 'string') invalid('Invalid sector')
  if (names.includes('basis')) handoverInteger(body.basis)
  if (kind === 'offer') { handoverInteger(body.recipientUserId, 1, Number.MAX_SAFE_INTEGER); handoverInteger(body.recipientMembershipVersion) }
  if (kind === 'report' && !(typeof body.coverage === 'number' && body.coverage > 0 && body.coverage <= 10)) invalid('Invalid coverage')
  return body as unknown as SectorCommandInput
}

/** Rebuild the ledger from its audit rows. A row that no longer applies refuses the whole board. */
async function load(tx: HandoverReader, incident: IncidentRow, buildLedger = true) {
  const rows = asRows<SectorAuditRow>(await tx.selectFrom(table).select(['sequence', 'actor_id', 'action', 'target_user_id', 'at_iso', 'request_id', 'request_digest', 'details_json']).where('incident_id', '=', incident.id).where('action', 'in', [openedAction, changedAction]).orderBy('sequence', 'asc').limit(sectorEventLimits.total + 2).execute())
  if (!rows.length) return null
  const ids = sectorIds(incident)
  try {
    const facts = rows.map(row => handoverPlain(JSON.parse(row.details_json), row.action === openedAction ? ['profile', 'kind', 'configDigest', 'contactTimeoutMs', 'offerTtlMs', 'maxSectorsPerMember', 'chances'] : ['profile', 'kind', 'sector', 'generation', 'coverage']))
    const open = facts[0] as unknown as OpenFacts
    if (rows.length > sectorEventLimits.total + 1 || rows[0]!.action !== openedAction || rows.slice(1).some(row => row.action !== changedAction) || facts.some(fact => fact.profile !== sectorProfile) || open.kind !== 'open' || open.configDigest !== hashHandover(incident.config_json!) || !Array.isArray(open.chances) || open.chances.length !== ids.length) conflict()
    const events = rows.slice(1).map((row, index): SectorLedgerEvent => {
      const fact = facts[index + 1] as unknown as ChangeFacts, base = { eventId: row.request_id, atMs: Date.parse(row.at_iso) }
      if (!sectorCommands.includes(fact.kind)) conflict()
      if (coordinatorKinds.includes(fact.kind) ? fact.kind !== 'offer' && fact.generation !== null : fact.generation === null) conflict()
      const actor = coordinatorKinds.includes(fact.kind) ? 'coordinator' : generation(row.actor_id, fact.generation!)
      if (fact.kind === 'contact' || fact.kind === 'resume-search') return { ...base, actor, kind: fact.kind }
      if (!Number.isSafeInteger(fact.sector) || fact.sector! < 0 || fact.sector! >= ids.length) conflict()
      const sectorId = sectorName(fact.sector!)
      if (fact.kind === 'offer') return { ...base, actor, kind: 'offer', sectorId, teamId: generation(row.target_user_id!, fact.generation!) }
      if (fact.kind === 'report') return { ...base, actor, kind: 'report', sectorId, coverage: fact.coverage! }
      return { ...base, actor, kind: fact.kind, sectorId }
    })
    const teams = new Set(events.flatMap(event => event.kind === 'offer' ? [event.teamId] : []))
    const build = (extra?: string) => {
      const ledger = createSectorLedger({ incidentId: 'incident', coordinatorId: 'coordinator', sectors: ids.map((_, index) => ({ id: sectorName(index), poa: open.chances[index]! })), teams: [...teams, ...(extra && !teams.has(extra) ? [extra] : [])].map(id => ({ id })), contactTimeoutMs: open.contactTimeoutMs, offerTtlMs: open.offerTtlMs, maxSectorsPerTeam: open.maxSectorsPerMember })
      for (const event of events) if (!ledger.apply(event).accepted) conflict()
      return ledger
    }
    // The last change of each sector, starting from the opening. Check-ins change no sector.
    const basis = ids.map(() => rows[0]!.sequence)
    let findBasis: number | null = null
    events.forEach((event, index) => {
      const sequence = rows[index + 1]!.sequence
      if ('sectorId' in event) basis[Number(event.sectorId.slice(7))] = sequence
      if (event.kind === 'find') findBasis = sequence
      if (event.kind === 'resume-search') { findBasis = null; basis.fill(sequence) }
    })
    return { ids, open, teams, build, ledger: buildLedger ? build() : null as unknown as ReturnType<typeof createSectorLedger>, basis, findBasis: findBasis as number | null, lastAtMs: Date.parse(rows.at(-1)!.at_iso), events: rows.length - 1 }
  }
  catch { throw new PublicSafetyAccessError(409, 'Stored sector responsibility is unavailable') }
}
type Loaded = NonNullable<Awaited<ReturnType<typeof load>>>

async function currentGenerations(tx: HandoverReader, incident: IncidentRow): Promise<Set<string>> {
  const rows = asRows<IncidentMemberRow>(await tx.selectFrom('public_safety_incident_members').selectAll().where('incident_id', '=', incident.id).where('active', '=', activeFlagValue()).execute())
  return new Set(rows.map(row => generation(row.user_id, row.version)))
}
async function projectBoard(tx: HandoverReader, access: SectorAccess, loaded: Loaded | null, nowMs: number): Promise<SectorBoard> {
  const coordinator = isCoordinator(access)
  const writing = access.principal.canCoordinate && access.incident.status === 'active'
  const empty = { profile: sectorProfile, coverageMeasured: false as const, vehicleControl: false as const }
  if (!loaded) return { ...empty, opened: false, actions: { canOpen: writing && coordinator, canResumeSearch: false, canCheckIn: false }, settings: null, findUnderReview: false, findBasis: null, successChance: 0, outsideChance: 0, sectors: [], events: 0 }
  const active = await currentGenerations(tx, access.incident), mine = generation(access.principal.userId, access.member.version)
  // A clock behind the last event must not make an expired offer or lost contact look current.
  const view = loaded.ledger.view(Math.max(nowMs, loaded.lastAtMs)), seesEveryone = coordinator || access.member.role === 'evidence-custodian'
  const holder = (team: string): SectorHolder => ({ mine: team === mine, userId: seesEveryone || team === mine ? parseGeneration(team).userId : null })
  const full = view.sectors.filter(sector => sector.owner === mine).length >= loaded.open.maxSectorsPerMember
  const sectors = view.sectors.map((sector, index): SectorRow => {
    const offerActive = sector.offer && active.has(sector.offer.teamId) ? sector.offer : null, owns = sector.owner === mine
    const offerRevoked = Boolean(sector.offer && !offerActive)
    const status = sector.status === 'find-reported' ? sector.status : sector.owner && !active.has(sector.owner) ? 'membership-ended' : offerRevoked && sector.status === 'offered' ? 'unassigned' : sector.status
    const actions: SectorRow['actions'] = []
    if (writing && coordinator) {
      if (sector.offer) actions.push('withdraw')
      else if (!view.findUnderReview) actions.push('offer')
      if (sector.owner) actions.push('revoke')
    }
    if (writing && offerActive?.teamId === mine) actions.push(...(view.findUnderReview || full ? ['decline'] as const : ['accept', 'decline'] as const))
    if (writing && owns) actions.push('report', 'find', 'release')
    const projectedOffer = offerActive ?? (offerRevoked && seesEveryone ? sector.offer : null)
    return { id: loaded.ids[index]!, basis: loaded.basis[index]!, status, owner: sector.owner ? holder(sector.owner) : null, offer: projectedOffer ? { ...holder(projectedOffer.teamId), expiresAt: new Date(projectedOffer.expiresAtMs).toISOString() } : null, chance: sector.initialPoa, coverage: sector.coverage, detected: sector.pod, remainingChance: sector.poa, actions }
  })
  return { ...empty, opened: true, actions: { canOpen: false, canResumeSearch: writing && coordinator && view.findUnderReview, canCheckIn: writing && loaded.teams.has(mine) }, settings: { contactTimeoutSeconds: loaded.open.contactTimeoutMs / 1000, offerSeconds: loaded.open.offerTtlMs / 1000, maxSectorsPerMember: loaded.open.maxSectorsPerMember }, findUnderReview: view.findUnderReview, findBasis: loaded.findBasis, successChance: view.pos, outsideChance: view.rowPoa, sectors, events: loaded.events }
}
/** Handle-taking projector shared by the desk, receipts and the workspace snapshot. */
export async function projectIncidentSectorBoard(tx: HandoverReader, access: SectorAccess, nowMs = Date.now()): Promise<SectorBoard> {
  return projectBoard(tx, access, await load(tx, access.incident), nowMs)
}
function release<T extends object>(value: T, incident: IncidentRow, tokenDeadline: number | undefined): T {
  const tagged = associateIncidentDeadline(value, minDeadline(Date.parse(incident.retain_until), tokenDeadline))
  assertIncidentDeadline(tagged)
  return tagged
}
async function locked(tx: TransactionHandle, key: string, ability: 'read' | 'write') {
  const row = asRow<IncidentRow>(await lockRow(tx, 'public_safety_incidents', { incident_key: key }))
  if (!row) throw new PublicSafetyAccessError(404, 'Incident is unavailable')
  return requireSectorAccess(key, ability, tx, row)
}
export async function readIncidentSectorBoard(key: string): Promise<SectorBoard> {
  await authorizePublicSafetySector(key, 'read')
  return checkedIncidentResult(transaction(async (tx) => {
    const access = await requireSectorAccess(key, 'read', tx)
    return release(await projectIncidentSectorBoard(tx, access), access.incident, access.principal.tokenDeadline)
  }))
}
/** An exact repeat by the same person returns the recorded result. It never applies twice. */
async function replay(tx: HandoverReader, access: SectorAccess, requestId: string, digest: string): Promise<SectorReceipt | null> {
  const row = asRow<SectorAuditRow>(await tx.selectFrom(table).select(['sequence', 'actor_id', 'action', 'request_digest']).where('incident_id', '=', access.incident.id).where('request_id', '=', requestId).executeTakeFirst())
  if (!row) return null
  if (row.actor_id !== access.principal.userId || row.request_digest !== digest || ![openedAction, changedAction].includes(row.action)) conflict()
  return { sequence: row.sequence, replayed: true, board: await projectIncidentSectorBoard(tx, access) }
}
async function append(tx: TransactionHandle, access: SectorAccess, input: { requestId: string, digest: string, action: Extract<IncidentAuditAction, `sector-${string}`>, targetUserId: number | null, at: string }, facts: OpenFacts | ChangeFacts, nextLoaded?: Loaded): Promise<SectorReceipt> {
  const details = JSON.stringify(facts)
  if (Buffer.byteLength(details, 'utf8') > 2048) conflict('Sector event exceeds its byte limit')
  const incident = await advance(tx, access.incident)
  assertIncidentPayload(incident)
  await tx.insertInto(table).values({ incident_id: incident.id, sequence: incident.version, actor_id: access.principal.userId, action: input.action, target_user_id: input.targetUserId, at_iso: input.at, request_id: input.requestId, request_digest: input.digest, details_json: details, created_at: input.at, updated_at: input.at }).execute()
  if (nextLoaded) {
    const seq = incident.version
    if (facts.kind === 'resume-search') { nextLoaded.findBasis = null; nextLoaded.basis.fill(seq) }
    else if (facts.kind === 'find') { nextLoaded.findBasis = seq; if (facts.sector !== null) nextLoaded.basis[facts.sector] = seq }
    else if (facts.kind !== 'contact' && facts.kind !== 'open' && facts.sector !== null) nextLoaded.basis[facts.sector] = seq
    nextLoaded.lastAtMs = Date.parse(input.at)
    nextLoaded.events++
    return { sequence: seq, replayed: false, board: await projectBoard(tx, { ...access, incident }, nextLoaded, Date.parse(input.at)) }
  }
  return { sequence: incident.version, replayed: false, board: await projectIncidentSectorBoard(tx, { ...access, incident }, Date.parse(input.at)) }
}
const digestOf = (key: string, userId: number, body: object) => hashHandover(JSON.stringify([sectorProfile, key, userId, body]))

export async function openIncidentSectorBoard(key: string, input: unknown): Promise<SectorReceipt> {
  const body = openInput(input)
  await authorizePublicSafetySector(key, 'write')
  return checkedIncidentResult(writeTransaction(async (tx) => {
    const access = await locked(tx, key, 'write'), digest = digestOf(key, access.principal.userId, body)
    const prior = await replay(tx, access, body.requestId, digest)
    if (prior) return release(prior, access.incident, access.principal.tokenDeadline)
    if (!isCoordinator(access)) throw new PublicSafetyAccessError(403, 'Only the current coordinator may open the sector board')
    if (await load(tx, access.incident)) conflict('The sector board is already open')
    const ids = sectorIds(access.incident), chance = new Map(body.chances.map(entry => [entry.sectorId, entry.chance]))
    if (chance.size !== ids.length || body.chances.length !== ids.length || ids.some(id => !chance.has(id))) invalid('Give one chance for each configured sector')
    const facts: OpenFacts = { profile: sectorProfile, kind: 'open', configDigest: hashHandover(access.incident.config_json!), contactTimeoutMs: body.contactTimeoutSeconds * 1000, offerTtlMs: body.offerSeconds * 1000, maxSectorsPerMember: body.maxSectorsPerMember, chances: ids.map(id => chance.get(id)!) }
    return release(await append(tx, access, { requestId: body.requestId, digest, action: openedAction, targetUserId: null, at: new Date().toISOString() }, facts), access.incident, access.principal.tokenDeadline)
  }))
}

export async function changeIncidentSectorBoard(key: string, input: unknown): Promise<SectorReceipt> {
  const body = commandInput(input)
  await authorizePublicSafetySector(key, 'write')
  return checkedIncidentResult(writeTransaction(async (tx) => {
    const access = await locked(tx, key, 'write'), digest = digestOf(key, access.principal.userId, body)
    const prior = await replay(tx, access, body.requestId, digest)
    if (prior) return release(prior, access.incident, access.principal.tokenDeadline)
    const loaded = await load(tx, access.incident, false) ?? conflict('The sector board is not open')
    const leading = coordinatorKinds.includes(body.kind)
    if (leading && !isCoordinator(access)) throw new PublicSafetyAccessError(403, 'Only the current coordinator may do this')
    if (loaded.events >= (leading || body.kind === 'release' ? sectorEventLimits.total : sectorEventLimits.routine)) conflict('Sector event capacity reached')
    const sector = 'sectorId' in body ? loaded.ids.indexOf(body.sectorId) : null
    if (sector === -1) invalid('Unknown sector')
    if ('basis' in body && body.basis !== (sector === null ? loaded.findBasis : loaded.basis[sector])) conflict()
    const at = new Date(), actor = leading ? 'coordinator' : generation(access.principal.userId, access.member.version)
    if (at.getTime() < loaded.lastAtMs) conflict('The clock is behind the last sector event')
    let recipient: string | undefined
    if (body.kind === 'offer') {
      const member = asRow<IncidentMemberRow>(await tx.selectFrom('public_safety_incident_members').selectAll().where('incident_id', '=', access.incident.id).where('user_id', '=', body.recipientUserId).executeTakeFirst())
      if (!member || !activeMember(member) || member.role === 'coordinator' || member.version !== body.recipientMembershipVersion) conflict('The recipient is not a current member')
      await requireHandoverHuman(tx, body.recipientUserId)
      recipient = generation(body.recipientUserId, member.version)
      if (!loaded.teams.has(recipient) && loaded.teams.size >= sectorEventLimits.generations) conflict('Sector member capacity reached')
    }
    const base = { eventId: body.requestId, atMs: at.getTime(), actor }, sectorId = sectorName(sector ?? 0)
    const event: SectorLedgerEvent = body.kind === 'contact' || body.kind === 'resume-search' ? { ...base, kind: body.kind } : body.kind === 'offer' ? { ...base, kind: 'offer', sectorId, teamId: recipient! } : body.kind === 'report' ? { ...base, kind: 'report', sectorId, coverage: body.coverage } : { ...base, kind: body.kind, sectorId }
    const ledger = loaded.build(recipient)
    if (!ledger.apply(event).accepted) conflict()
    if (recipient) loaded.teams.add(recipient)
    loaded.ledger = ledger
    const facts: ChangeFacts = { profile: sectorProfile, kind: body.kind, sector, generation: body.kind === 'offer' ? body.recipientMembershipVersion : leading ? null : access.member.version, coverage: body.kind === 'report' ? body.coverage : null }
    return release(await append(tx, access, { requestId: body.requestId, digest, action: changedAction, targetUserId: body.kind === 'offer' ? body.recipientUserId : null, at: at.toISOString() }, facts, loaded), access.incident, access.principal.tokenDeadline)
  }))
}

/**
 * Whether this person may search the incident's selected sector. Without an open board there is no
 * rule. `start` also needs current contact and no find under review; `hold` only checks they still own it.
 */
export async function requireSectorResponsibility(tx: HandoverReader, access: SectorAccess, stage: 'start' | 'hold'): Promise<void> {
  const loaded = await load(tx, access.incident)
  if (!loaded) return
  const index = loaded.ids.indexOf((JSON.parse(access.incident.config_json!) as { sectorId: string }).sectorId)
  const view = loaded.ledger.view(Math.max(Date.now(), loaded.lastAtMs)), mine = generation(access.principal.userId, access.member.version)
  if (stage === 'start' ? !sectorCollectionAdmission(view, mine, sectorName(index)).admitted : view.sectors[index]?.owner !== mine) conflict('You are not responsible for this sector')
}
