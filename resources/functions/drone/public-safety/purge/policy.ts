import type { TransactionHandle } from '@stacksjs/orm'
import type { IncidentRow } from '../access/policy'
import type { PurgeAbility } from './types'
import { Gate } from '@stacksjs/auth/gate'
import { db } from '@stacksjs/database/runtime'
import { env } from '@stacksjs/env'
import { PublicSafetyAccessError } from '../access/errors'
import { requirePublicSafetyRetentionAccess } from '../retention/policy'
import { validateIncidentKey } from '../access/policy'
import { purgeAbilities } from './types'
export type { PurgeAbility } from './types'

const verifiedPurgeAccess = new WeakMap<object, { userId: number, key: string, ability: PurgeAbility }>()

export function purgeEnabled(): boolean { return env.PUBLIC_SAFETY_PURGE_ENABLED === true }
export function requirePurgeEnabled(): void { if (!purgeEnabled()) throw new PublicSafetyAccessError(409, 'Local purge execution is disabled') }
export async function requirePublicSafetyPurgeAccess(key: string, ability: PurgeAbility, handle: Pick<TransactionHandle, 'selectFrom'> = db.primary, locked?: IncidentRow) {
  validateIncidentKey(key)
  if (!purgeAbilities.includes(ability)) throw new PublicSafetyAccessError(422, 'Invalid purge ability')
  const access = await requirePublicSafetyRetentionAccess(key, ability === 'accept' || ability === 'retry' ? 'manage' : 'read', handle, locked)
  verifiedPurgeAccess.set(access, { userId: access.principal.userId, key, ability })
  return access
}
export async function publicSafetyPurgeGate(user: unknown, key: string, ability: PurgeAbility, preVerified?: object): Promise<boolean> {
  if (preVerified && typeof preVerified === 'object') {
    const tagged = verifiedPurgeAccess.get(preVerified)
    if (tagged && tagged.key === key && tagged.ability === ability) {
      return !!user && typeof user === 'object' && 'id' in user && user.id === tagged.userId
    }
  }
  const access = await requirePublicSafetyPurgeAccess(key, ability)
  return !!user && typeof user === 'object' && 'id' in user && user.id === access.principal.userId
}
export async function authorizePublicSafetyPurge(key: string, ability: PurgeAbility): Promise<void> {
  const access = await requirePublicSafetyPurgeAccess(key, ability)
  if (!await Gate.allows(`public-safety:purge-${ability}`, access.principal.user, key, access)) throw new PublicSafetyAccessError(403, 'This purge action is not permitted')
}
