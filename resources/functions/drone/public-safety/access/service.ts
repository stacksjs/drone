import type { IncidentAbility, IncidentAuditOptions, IncidentAuditPage, IncidentAuditAction, IncidentProjection, MembershipChangeProjection, AssignableIncidentRole } from './types'
import type { IncidentRow, IncidentMemberRow } from './policy'
import { Gate } from '@stacksjs/auth/gate'
import { asRow, asRows, lockRow, writeTransaction } from '@stacksjs/database/runtime'
import { isUniqueViolation, transaction } from '@stacksjs/orm'
import { planPublicSafetyMission } from '../planner'
import { publicSafetyRecordingData } from '../evidence'
import { PublicSafetyAccessError } from './errors'
import { livePermissions } from './live-permissions'
import { queueIncidentWorkspaceRefresh } from '../workspace/updates'
import { requirePublicSafetyPrincipal } from './principal'
import { requireIncidentAccess, tagVerifiedCreatePrincipal, validateIncidentKey } from './policy'
import { associateIncidentDeadline, assertIncidentDeadline, checkedIncidentResult, minDeadline } from './deadline'

import { maximumVersion, exactRecord, expectedVersion, projection, audit, mutation, advance, pagination } from './mutations'

export { PublicSafetyAccessError } from './errors'
export async function authorizePublicSafetyCreate(): Promise<void> {
  const principal = await requirePublicSafetyPrincipal('coordinate', true)
  tagVerifiedCreatePrincipal(principal)
  if (!await Gate.allows('public-safety:create', principal.user, principal)) throw new PublicSafetyAccessError(403, 'Incident creation is not permitted')
}
export async function authorizePublicSafetyIncident(key: string, ability: IncidentAbility): Promise<void> {
  const access = await requireIncidentAccess(key, ability)
  if (!await Gate.allows(`public-safety:${ability}`, access.principal.user, key, access)) throw new PublicSafetyAccessError(403, 'This incident action is not permitted')
}
export async function createPublicSafetyIncident(input: unknown): Promise<IncidentProjection> {
  const body = exactRecord(input, ['config'])
  let plan: ReturnType<typeof planPublicSafetyMission>
  try { plan = planPublicSafetyMission(body.config) }
  catch { throw new PublicSafetyAccessError(422, 'Invalid incident configuration') }
  validateIncidentKey(plan.config.id)
  // Police observation needs a named authority. The app records the reference and does not judge it.
  if (plan.config.purpose === 'lawful-police-observation' && (plan.config.purposeAuthority.status === 'unqualified' || plan.config.purposeAuthority.reference === null)) throw new PublicSafetyAccessError(422, 'Police observation needs a declared authority reference')
  const expiry = Date.parse(plan.config.retention.expiresAt)
  if (expiry <= Date.now() || expiry - Date.now() > 366 * 86400000) throw new PublicSafetyAccessError(422, 'Incident retention must expire within the next 366 days')
  const configJson = publicSafetyRecordingData(plan.config)
  await authorizePublicSafetyCreate()
  try {
    return await checkedIncidentResult(writeTransaction(async tx => {
      const principal = await requirePublicSafetyPrincipal('coordinate', true)
      // The native user row serializes simultaneous creates from this coordinating account.
      if (!await lockRow(tx, 'users', { id: principal.userId })) throw new PublicSafetyAccessError(401, 'The incident account is unavailable')
      if (expiry <= Date.now()) throw new PublicSafetyAccessError(422, 'Incident retention has expired')
      if (await tx.selectFrom('public_safety_incidents').select('id').where('incident_key', '=', plan.config.id).executeTakeFirst()) throw new PublicSafetyAccessError(409, 'Incident key already exists')
      const at = new Date().toISOString()
      await tx.insertInto('public_safety_incidents').values({ incident_key: plan.config.id, version: 1, coordinator_id: principal.userId, status: 'active', purpose: plan.config.purpose, revision: plan.config.revision, config_json: configJson, retain_until: plan.config.retention.expiresAt, created_at: at, updated_at: at }).execute()
      const incident = asRow<IncidentRow>(await tx.selectFrom('public_safety_incidents').selectAll().where('incident_key', '=', plan.config.id).executeTakeFirst())!
      await tx.insertInto('public_safety_incident_members').values({ incident_id: incident.id, user_id: principal.userId, role: 'coordinator', active: true, version: 1, granted_by: principal.userId, revoked_by: null, created_at: at, updated_at: at }).execute()
      await audit(tx, incident, principal.userId, 'created', null, { revision: incident.revision, purpose: incident.purpose })
      queueIncidentWorkspaceRefresh(incident.id)
      const member = asRow<IncidentMemberRow>(await tx.selectFrom('public_safety_incident_members').selectAll().where('incident_id', '=', incident.id).where('user_id', '=', principal.userId).executeTakeFirst())!
      const result = associateIncidentDeadline(projection(incident, member), minDeadline(Date.parse(incident.retain_until), principal.tokenDeadline))
      assertIncidentDeadline(result)
      return result
    }))
  }
  catch (error) {
    if (isUniqueViolation(error)) throw new PublicSafetyAccessError(409, 'Incident key already exists')
    throw error
  }
}

export async function readPublicSafetyIncident(key: string): Promise<IncidentProjection> {
  await authorizePublicSafetyIncident(key, 'view')
  return checkedIncidentResult(transaction(async tx => {
    const { incident, member, principal } = await requireIncidentAccess(key, 'view', tx)
    return associateIncidentDeadline(projection(incident, member), minDeadline(Date.parse(incident.retain_until), principal.tokenDeadline))
  }))
}

export async function changePublicSafetyMembership(key: string, input: unknown): Promise<MembershipChangeProjection> {
  const body = exactRecord(input, ['expectedVersion', 'userId', 'role']), expected = expectedVersion(body.expectedVersion)
  if (!Number.isSafeInteger(body.userId) || (body.userId as number) < 1 || body.role !== null && !['pilot', 'observer', 'reviewer', 'evidence-custodian'].includes(body.role as string)) throw new PublicSafetyAccessError(422, 'Invalid incident membership')
  const userId = body.userId as number, role = body.role as AssignableIncidentRole | null
  await authorizePublicSafetyIncident(key, 'manage-members')
  return mutation(key, 'manage-members', expected, async (tx, access) => {
    if (userId === access.incident.coordinator_id) throw new PublicSafetyAccessError(409, 'Coordinator transfer requires an explicit handover workflow')
    const targetUser = await tx.selectFrom('users').select('id').where('id', '=', userId).executeTakeFirst()
    const targetPermissions = targetUser && role !== null ? await livePermissions(userId) : []
    if (!targetUser || (role !== null && !targetPermissions.some(permission => permission.guard_name === 'web' && permission.name === 'public-safety:access'))) {
      throw new PublicSafetyAccessError(422, 'Membership requires an eligible account')
    }
    const member = asRow<IncidentMemberRow>(await tx.selectFrom('public_safety_incident_members').selectAll().where('incident_id', '=', access.incident.id).where('user_id', '=', userId).executeTakeFirst())
    if (role === null && (!member || member.active !== true && member.active !== 1)) throw new PublicSafetyAccessError(409, 'The incident membership is already inactive')
    const at = new Date().toISOString(), nextVersion = (member?.version ?? 0) + 1
    if (nextVersion > maximumVersion) throw new PublicSafetyAccessError(409, 'Membership version capacity reached')
    const values = { role: role ?? member!.role, active: role !== null, version: nextVersion, granted_by: role === null ? undefined : access.principal.userId, revoked_by: role === null ? access.principal.userId : null, updated_at: at }
    if (member) {
      const { granted_by, ...rest } = values
      await tx.updateTable('public_safety_incident_members').set(granted_by === undefined ? rest : { ...rest, granted_by }).where('id', '=', member.id).execute()
    }
    else await tx.insertInto('public_safety_incident_members').values({ ...values, incident_id: access.incident.id, user_id: userId, created_at: at }).execute()
    const incident = await advance(tx, access.incident)
    await audit(tx, incident, access.principal.userId, role === null ? 'member-revoked' : 'member-granted', userId, { role: values.role, active: values.active, membershipVersion: nextVersion })
    return { incident: projection(incident, access.member), membership: { userId, role: values.role, active: values.active, version: nextVersion } }
  })
}

export async function closePublicSafetyIncident(key: string, input: unknown): Promise<IncidentProjection> {
  const expected = expectedVersion(exactRecord(input, ['expectedVersion']).expectedVersion)
  await authorizePublicSafetyIncident(key, 'close')
  return mutation(key, 'close', expected, async (tx, access) => {
    const incident = await advance(tx, access.incident, true)
    await audit(tx, incident, access.principal.userId, 'closed', null, {})
    return projection(incident, access.member)
  })
}

export async function readPublicSafetyAudit(key: string, options: IncidentAuditOptions = {}): Promise<IncidentAuditPage> {
  const { after, limit } = pagination(options)
  await authorizePublicSafetyIncident(key, 'audit')
  return checkedIncidentResult(transaction(async tx => {
    const { incident, principal } = await requireIncidentAccess(key, 'audit', tx)
    const rows = asRows<{ sequence: number, actor_id: number, action: IncidentAuditAction, target_user_id: number | null, at_iso: string, details_json: string }>(await tx.selectFrom('public_safety_audits').select(['sequence', 'actor_id', 'action', 'target_user_id', 'at_iso', 'details_json']).where('incident_id', '=', incident.id).where('sequence', '>', after).orderBy('sequence', 'asc').limit(limit + 1).execute())
    const entries = rows.slice(0, limit).map(row => ({ sequence: row.sequence, actorId: row.actor_id, action: row.action, targetUserId: row.target_user_id, at: row.at_iso, details: JSON.parse(row.details_json) }))
    return associateIncidentDeadline({ entries, cursor: entries.at(-1)?.sequence ?? after, hasMore: rows.length > limit }, minDeadline(Date.parse(incident.retain_until), principal.tokenDeadline))
  }))
}
