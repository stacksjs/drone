import type { TransactionHandle } from '@stacksjs/orm'
import type { IncidentAbility, IncidentRole } from './types'
import { asRow, db, resolvedDatabaseDriver } from '@stacksjs/database/runtime'
import { incidentAbilities } from './types'
import { PublicSafetyAccessError } from './errors'
import { requirePublicSafetyPrincipal } from './principal'

export interface IncidentRow {
  id: number
  incident_key: string
  version: number
  coordinator_id: number
  status: 'active' | 'closed' | 'purged'
  purpose: 'search-and-rescue' | 'fire-observation' | 'disaster-assessment' | 'lawful-police-observation' | null
  revision: string | null
  config_json: string | null
  retain_until: string
}
export type ContentIncidentRow = IncidentRow & { status: 'active' | 'closed', purpose: NonNullable<IncidentRow['purpose']>, revision: string, config_json: string }
export function assertIncidentPayload(incident: IncidentRow): asserts incident is ContentIncidentRow {
  if (incident.status === 'purged' || incident.config_json === null || incident.purpose === null || incident.revision === null) throw new PublicSafetyAccessError(404, 'Incident is unavailable')
}
export async function requireIncidentUnfrozen(handle: Pick<TransactionHandle, 'selectFrom'>, incidentId: number): Promise<void> {
  const scope = asRow<{ freeze_state: string }>(await handle.selectFrom('public_safety_retention_scopes').select('freeze_state').where('incident_id', '=', incidentId).executeTakeFirst())
  if (scope && scope.freeze_state !== 'retained') throw new PublicSafetyAccessError(409, 'Incident is frozen for accepted purge')
}
export interface IncidentMemberRow {
  id: number
  incident_id: number
  user_id: number
  role: IncidentRole
  active: boolean | number
  version: number
}
export function validateIncidentKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || key.match(/^[a-z][a-z0-9-]{0,63}$/)?.[0] !== key) throw new PublicSafetyAccessError(422, 'Invalid incident key')
}
export function incidentPermission(member: IncidentMemberRow, incident: IncidentRow, ability: IncidentAbility): boolean {
  if (member.active !== true && member.active !== 1) return false
  if (ability === 'view') return true
  if (ability === 'audit') return member.role === 'evidence-custodian' || member.role === 'coordinator' && member.user_id === incident.coordinator_id
  if (ability === 'observation-create') return true
  if (ability === 'source-register' && (member.role === 'pilot' || member.role === 'evidence-custodian')) return true
  if (ability === 'review-append' && member.role === 'reviewer') return true
  return member.role === 'coordinator' && member.user_id === incident.coordinator_id
}

const verifiedIncidentAccess = new WeakMap<object, { userId: number, key: string, ability: IncidentAbility }>()
const verifiedCreateAccess = new WeakMap<object, number>()

export function activeFlagValue(): boolean | number {
  return resolvedDatabaseDriver() === 'postgres' ? true : 1
}

export function matchesGateUserId(user: unknown, expectedUserId: number): boolean {
  if (!user || typeof user !== 'object' || !('id' in user)) return false
  const raw = (user as { id?: unknown }).id
  if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw === expectedUserId
  if (typeof raw === 'bigint') return raw >= 1n && raw <= BigInt(Number.MAX_SAFE_INTEGER) && Number(raw) === expectedUserId
  if (typeof raw === 'string' && /^[1-9]\d{0,15}$/.test(raw)) {
    const parsed = Number(raw)
    return Number.isSafeInteger(parsed) && parsed === expectedUserId
  }
  return false
}

export function tagVerifiedCreatePrincipal(principal: { userId: number }): void {
  verifiedCreateAccess.set(principal, principal.userId)
}

/** Recheck current token, platform grant, retention and membership on the actual native connection. */
export async function requireIncidentAccess(key: string, ability: IncidentAbility, handle: Pick<TransactionHandle, 'selectFrom'> = db.primary, locked?: IncidentRow) {
  validateIncidentKey(key)
  if (!incidentAbilities.includes(ability)) throw new PublicSafetyAccessError(422, 'Invalid incident ability')
  const principal = await requirePublicSafetyPrincipal(ability === 'view' || ability === 'audit' ? 'read' : 'coordinate')
  const incident = locked ?? asRow<IncidentRow>(await handle.selectFrom('public_safety_incidents').selectAll().where('incident_key', '=', key).executeTakeFirst())
  if (!incident || !Number.isFinite(Date.parse(incident.retain_until)) || Date.parse(incident.retain_until) <= Date.now()) throw new PublicSafetyAccessError(404, 'Incident is unavailable')
  assertIncidentPayload(incident)
  const member = asRow<IncidentMemberRow>(await handle.selectFrom('public_safety_incident_members').selectAll().where('incident_id', '=', incident.id).where('user_id', '=', principal.userId).executeTakeFirst())
  if (!member || !incidentPermission(member, incident, ability)) throw new PublicSafetyAccessError(403, 'This incident action is not permitted')
  await requireIncidentUnfrozen(handle, incident.id)
  if ((ability !== 'view' && ability !== 'audit') && incident.status !== 'active') throw new PublicSafetyAccessError(409, 'The incident is closed')
  const result = { principal, incident, member }
  verifiedIncidentAccess.set(result, { userId: principal.userId, key, ability })
  return result
}

/** app/Gates delegates here. The supplied Gate user is checked against native request identity, never treated as a principal. */
export async function publicSafetyIncidentGate(user: unknown, key: string, ability: IncidentAbility, preVerified?: object): Promise<boolean> {
  if (preVerified && typeof preVerified === 'object') {
    const tagged = verifiedIncidentAccess.get(preVerified)
    if (tagged && tagged.key === key && tagged.ability === ability) {
      return matchesGateUserId(user, tagged.userId)
    }
  }
  const access = await requireIncidentAccess(key, ability)
  return matchesGateUserId(user, access.principal.userId)
}
export async function publicSafetyCreateGate(user: unknown, preVerified?: object): Promise<boolean> {
  if (preVerified && typeof preVerified === 'object') {
    const taggedUserId = verifiedCreateAccess.get(preVerified)
    if (taggedUserId !== undefined) {
      return matchesGateUserId(user, taggedUserId)
    }
  }
  const principal = await requirePublicSafetyPrincipal('coordinate', true)
  return matchesGateUserId(user, principal.userId)
}
