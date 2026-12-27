import { describe, expect, test } from 'bun:test'
import { incidentDataExposureBoundary } from '../../resources/functions/drone/public-safety/access/exposure'
import { incidentHttpBoundary } from '../../resources/functions/drone/public-safety/access/http'
import { patrolHttpBoundary } from '../../resources/functions/drone/navigation/review/http'
import databaseConfig from '../../config/database'
import PublicSafetyIncidentMember from '../../app/Models/PublicSafetyIncidentMember'
import PublicSafetyObservation from '../../app/Models/PublicSafetyObservation'
import PublicSafetyManagedArtifact from '../../app/Models/PublicSafetyManagedArtifact'

describe('Wave 7 Chunk 11 backend HTTP boundaries, config and models', () => {
  test('HEAD error responses across incident, patrol and exposure boundaries have empty bodies', async () => {
    const incidentRes = await incidentHttpBoundary(
      new Request('http://127.0.0.1/api/public-safety/incidents/inc-1/workspace', { method: 'HEAD' }),
      () => new Response('sensitive error', { status: 401 }),
    )
    expect(incidentRes?.status).toBe(401)
    expect(await incidentRes?.text()).toBe('')
    expect(incidentRes?.headers.get('www-authenticate')).toBe('Bearer')

    const patrolRes = await patrolHttpBoundary(
      new Request('http://127.0.0.1/api/patrol/reviews/rev-1', { method: 'HEAD' }),
      () => new Response('sensitive error', { status: 403 }),
    )
    expect(patrolRes?.status).toBe(403)
    expect(await patrolRes?.text()).toBe('')

    const exposureRes = await incidentDataExposureBoundary(
      new Request('http://127.0.0.1/api/dashboard', { method: 'HEAD' }),
      () => new Response('should not run'),
    )
    expect(exposureRes?.status).toBe(404)
    expect(await exposureRes?.text()).toBe('')
  })

  test('database sensitiveColumns and PublicSafety model nullability/indexes are declared', () => {
    const sensitive = databaseConfig.queryLogging?.sensitiveColumns ?? []
    expect(sensitive).toContain('public_safety_managed_artifacts.request_id')
    expect(sensitive).toContain('public_safety_managed_artifacts.operation_nonce')
    expect(sensitive).toContain('public_safety_purge_items.planned_sha256')
    expect(sensitive).toContain('public_safety_purge_items.observed_sha256')

    expect(PublicSafetyManagedArtifact.attributes.receiptJson.nullable).toBe(true)
    expect(PublicSafetyManagedArtifact.attributes.outcomeCode.nullable).toBe(true)
    expect(PublicSafetyIncidentMember.indexes.some(i => i.name === 'public_safety_incident_members_user_id_idx')).toBe(true)
    expect(PublicSafetyObservation.indexes.some(i => i.name === 'public_safety_observation_sequence' && i.unique === true)).toBe(true)
  })
})
