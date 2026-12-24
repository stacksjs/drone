import type { IncidentRequest } from '../access/http'
import { execute, readBody } from '../access/http'
import { strictCanonicalInteger, strictIncidentQuery } from '../access/query'
import { authorizePublicSafetyRetention } from './policy'
import { previewPublicSafetyRetention, enrollPublicSafetyRetention, readPublicSafetyRetention, reviewPublicSafetyRetentionHold, listPublicSafetyRetentionEvents, revokePublicSafetyCustodyMember } from './service'

function query(request: IncidentRequest, paginated = false) {
  const values = strictIncidentQuery(request.url, paginated ? ['after', 'limit'] : [], 'Invalid retention query')
  return {
    afterSequence: strictCanonicalInteger(values.after, { name: 'after', fallback: 0, min: 0, max: 2147483647 }, 'Invalid retention cursor'),
    limit: strictCanonicalInteger(values.limit, { name: 'limit', fallback: 100, min: 1, max: 100 }, 'Invalid retention cursor'),
  }
}
function key(request: IncidentRequest) { return request.getParam('incident') ?? '' }

export function previewRetentionHttp(request: IncidentRequest) {
  return execute(async () => {
    const incident = key(request)
    await authorizePublicSafetyRetention(incident, 'read')
    query(request)
    return previewPublicSafetyRetention(incident)
  })
}
export function enrollRetentionHttp(request: IncidentRequest) {
  return execute(async () => {
    const incident = key(request)
    await authorizePublicSafetyRetention(incident, 'manage')
    query(request)
    return enrollPublicSafetyRetention(incident, await readBody(request, 8192))
  })
}
export function readRetentionHttp(request: IncidentRequest) {
  return execute(async () => {
    const incident = key(request)
    await authorizePublicSafetyRetention(incident, 'read')
    query(request)
    return readPublicSafetyRetention(incident)
  })
}
export function reviewRetentionHoldHttp(request: IncidentRequest) {
  return execute(async () => {
    const incident = key(request)
    await authorizePublicSafetyRetention(incident, 'manage')
    query(request)
    return reviewPublicSafetyRetentionHold(incident, await readBody(request, 8192))
  })
}
export function listRetentionEventsHttp(request: IncidentRequest) {
  return execute(async () => {
    const incident = key(request)
    await authorizePublicSafetyRetention(incident, 'read')
    return listPublicSafetyRetentionEvents(incident, query(request, true))
  })
}
export function revokeCustodyMemberHttp(request: IncidentRequest) {
  return execute(async () => {
    const incident = key(request)
    await authorizePublicSafetyRetention(incident, 'revoke')
    query(request)
    return revokePublicSafetyCustodyMember(incident, await readBody(request, 8192))
  })
}
