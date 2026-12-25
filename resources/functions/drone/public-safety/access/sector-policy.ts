import type { HandoverAbility, HandoverReader } from './handover-policy'
import type { IncidentRow } from './policy'
import { Gate } from '@stacksjs/auth/gate'
import { PublicSafetyAccessError } from './errors'
import { requireHandoverAccess } from './handover-policy'

const verifiedSectorAccess = new WeakMap<object, { userId: number, key: string, ability: HandoverAbility }>()

/** Every active member may read the board or answer for their own sectors. Commands check the role again. */
export async function requireSectorAccess(key: string, ability: HandoverAbility, handle?: HandoverReader, locked?: IncidentRow) {
  const access = await requireHandoverAccess(key, ability, handle, locked)
  verifiedSectorAccess.set(access, { userId: access.principal.userId, key, ability })
  return access
}
export type SectorAccess = Awaited<ReturnType<typeof requireSectorAccess>>
export async function publicSafetySectorGate(user: unknown, key: string, ability: HandoverAbility, preVerified?: object): Promise<boolean> {
  if (preVerified && typeof preVerified === 'object') {
    const tagged = verifiedSectorAccess.get(preVerified)
    if (tagged && tagged.key === key && tagged.ability === ability) {
      return !!user && typeof user === 'object' && 'id' in user && user.id === tagged.userId
    }
  }
  const access = await requireSectorAccess(key, ability)
  return !!user && typeof user === 'object' && 'id' in user && user.id === access.principal.userId
}
export async function authorizePublicSafetySector(key: string, ability: HandoverAbility): Promise<void> {
  const access = await requireSectorAccess(key, ability)
  if (!await Gate.allows(`public-safety:sector-${ability}`, access.principal.user, key, access)) throw new PublicSafetyAccessError(403, 'This sector action is not permitted')
}
