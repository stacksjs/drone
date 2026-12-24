import type { IncidentRequest } from '../access/http'
import { execute, failure, privateHeaders, readBody } from '../access/http'
import { strictCanonicalInteger, strictIncidentQuery } from '../access/query'
import { assertIncidentDeadline, associateIncidentDeadline, incidentDeadline } from '../access/deadline'
import { authorizePublicSafetyPurge } from './policy'
import { acceptPublicSafetyPurge, listPublicSafetyPurgeEvents, previewPublicSafetyPurge, readPublicSafetyPurge, retryPublicSafetyPurge } from './service'

function incident(request: IncidentRequest) { return request.getParam('incident') ?? '' }
function purge(request: IncidentRequest) { return request.getParam('purge') ?? '' }
function query(request: IncidentRequest, paginated = false) {
  const values = strictIncidentQuery(request.url, paginated ? ['after', 'limit'] : [], 'Invalid purge query')
  return {
    after: strictCanonicalInteger(values.after, { name: 'after', fallback: 0, min: 0, max: 2147483647 }, 'Invalid purge cursor'),
    limit: strictCanonicalInteger(values.limit, { name: 'limit', fallback: 100, min: 1, max: 100 }, 'Invalid purge cursor'),
  }
}

export function previewPurgeHttp(request: IncidentRequest): Promise<Response> {
  return execute(async () => {
    const key = incident(request)
    await authorizePublicSafetyPurge(key, 'preview')
    query(request)
    return previewPublicSafetyPurge(key)
  })
}
export async function acceptPurgeHttp(request: IncidentRequest): Promise<Response> {
  try {
    const key = incident(request)
    await authorizePublicSafetyPurge(key, 'accept')
    query(request)
    const receipt = await acceptPublicSafetyPurge(key, await readBody(request, 8192))
    assertIncidentDeadline(receipt)
    const result = associateIncidentDeadline(Response.json(receipt, { status: receipt.replayed ? 200 : 202, headers: privateHeaders }), incidentDeadline(receipt))
    assertIncidentDeadline(result)
    return result
  }
  catch (error) { return failure(error) }
}
export function readPurgeHttp(request: IncidentRequest): Promise<Response> {
  return execute(async () => {
    const key = incident(request)
    await authorizePublicSafetyPurge(key, 'read')
    query(request)
    return readPublicSafetyPurge(key, purge(request))
  })
}
export function listPurgeEventsHttp(request: IncidentRequest): Promise<Response> {
  return execute(async () => {
    const key = incident(request)
    await authorizePublicSafetyPurge(key, 'events')
    return listPublicSafetyPurgeEvents(key, purge(request), query(request, true))
  })
}
export async function retryPurgeHttp(request: IncidentRequest): Promise<Response> {
  try {
    const key = incident(request)
    await authorizePublicSafetyPurge(key, 'retry')
    query(request)
    const receipt = await retryPublicSafetyPurge(key, purge(request), await readBody(request, 8192))
    assertIncidentDeadline(receipt)
    const result = associateIncidentDeadline(Response.json(receipt, { status: receipt.replayed ? 200 : 202, headers: privateHeaders }), incidentDeadline(receipt))
    assertIncidentDeadline(result)
    return result
  }
  catch (error) { return failure(error) }
}
