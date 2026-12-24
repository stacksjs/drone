import type { HandoverAbility, HandoverReader } from './handover-policy'
import type { IncidentRow } from './policy'
import { Gate } from '@stacksjs/auth/gate'
import { PublicSafetyAccessError } from './errors'
import { requireHandoverAccess } from './handover-policy'

/** Every active member may read the board or answer for their own sectors. Commands check the role again. */
export function requireSectorAccess(key: string, ability: HandoverAbility, handle?: HandoverReader, locked?: IncidentRow) {
  return requireHandoverAccess(key, ability, handle, locked)
}
export type SectorAccess = Awaited<ReturnType<typeof requireSectorAccess>>
export async function publicSafetySectorGate(user: unknown, key: string, ability: HandoverAbility): Promise<boolean> {
  const access = await requireSectorAccess(key, ability)
  return !!user && typeof user === 'object' && 'id' in user && user.id === access.principal.userId
}
export async function authorizePublicSafetySector(key: string, ability: HandoverAbility): Promise<void> {
  const access = await requireSectorAccess(key, ability)
  if (!await Gate.allows(`public-safety:sector-${ability}`, access.principal.user, key)) throw new PublicSafetyAccessError(403, 'This sector action is not permitted')
}
