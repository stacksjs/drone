import type { TransactionHandle } from '@stacksjs/orm'
import type { IncidentRow } from '../access/policy'
import type { ManagedAbility } from './types'
import { Gate } from '@stacksjs/auth/gate'
import { db } from '@stacksjs/database/runtime'
import { requireIncidentAccess, validateIncidentKey, assertIncidentPayload, requireIncidentUnfrozen } from '../access/policy'
import { requirePublicSafetyRetentionAccess } from '../retention/policy'
import { PublicSafetyAccessError } from '../access/errors'
import { projection } from '../access/mutations'
import { managedAbilities } from './types'
export type { ManagedAbility } from './types'

export function managedDeadline(incident: IncidentRow, tokenDeadline?: number | null): void {
  const now = Date.now()
  if (tokenDeadline !== undefined && tokenDeadline !== null && (!Number.isFinite(tokenDeadline) || tokenDeadline <= now)) {
    throw new PublicSafetyAccessError(401, 'A valid incident access token is required')
  }
  if (!Number.isFinite(Date.parse(incident.retain_until)) || Date.parse(incident.retain_until) <= now) throw new PublicSafetyAccessError(404, 'Incident is unavailable')
}
const verifiedManagedAccess = new WeakMap<object, { userId: number, key: string, ability: ManagedAbility }>()

export async function requirePublicSafetyManagedAccess(key: string, ability: ManagedAbility, handle: Pick<TransactionHandle, 'selectFrom'> = db.primary, locked?: IncidentRow) {
  validateIncidentKey(key)
  if (!managedAbilities.includes(ability)) throw new PublicSafetyAccessError(422, 'Invalid managed dataset ability')
  const access = ability === 'create' || ability === 'reconcile'
    ? await requirePublicSafetyRetentionAccess(key, 'manage', handle, locked)
    : await requireIncidentAccess(key, ability === 'events' ? 'audit' : 'view', handle, locked)
  managedDeadline(access.incident)
  if ((ability === 'create' || ability === 'reconcile') && access.incident.status !== 'active') throw new PublicSafetyAccessError(409, 'The incident is closed')
  assertIncidentPayload(access.incident)
  await requireIncidentUnfrozen(handle, access.incident.id)
  projection(access.incident, access.member)
  const result = { ...access, incident: access.incident }
  verifiedManagedAccess.set(result, { userId: access.principal.userId, key, ability })
  return result
}
export async function publicSafetyManagedGate(user: unknown, key: string, ability: ManagedAbility, preVerified?: object): Promise<boolean> {
  if (preVerified && typeof preVerified === 'object') {
    const tagged = verifiedManagedAccess.get(preVerified)
    if (tagged && tagged.key === key && tagged.ability === ability) {
      return !!user && typeof user === 'object' && 'id' in user && user.id === tagged.userId
    }
  }
  const access = await requirePublicSafetyManagedAccess(key, ability)
  return !!user && typeof user === 'object' && 'id' in user && user.id === access.principal.userId
}
export async function authorizePublicSafetyManaged(key: string, ability: ManagedAbility): Promise<void> {
  const access = await requirePublicSafetyManagedAccess(key, ability)
  if (!await Gate.allows(`public-safety:managed-${ability}`, access.principal.user, key, access)) throw new PublicSafetyAccessError(403, 'This managed dataset action is not permitted')
}
