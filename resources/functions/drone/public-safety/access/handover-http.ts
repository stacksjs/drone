import type { IncidentRequest } from './http'
import { strictCanonicalInteger, strictIncidentQuery } from './query'
import { execute, readBody } from './http'
import { authorizePublicSafetyHandover } from './handover-policy'
import { decideIncidentHandover, offerIncidentCoordination, readIncidentHandoverDesk } from './handover'

export function readHandoverBody(request: IncidentRequest): Promise<unknown> {
  return readBody(request, 8192)
}
function incident(request: IncidentRequest) { return request.getParam('incident') ?? '' }
function query(request: IncidentRequest, reading = false) {
  const values = strictIncidentQuery(request.url, reading ? ['offer', 'after', 'limit'] : [], 'Invalid handover query')
  return {
    ...(Object.hasOwn(values, 'offer') ? { offerKey: values.offer! } : {}),
    afterSequence: strictCanonicalInteger(values.after, { name: 'after', fallback: 0, min: 0, max: 2147483647 }, 'Invalid handover cursor'),
    limit: strictCanonicalInteger(values.limit, { name: 'limit', fallback: 100, min: 1, max: 100 }, 'Invalid handover cursor'),
  }
}
export function readHandoverDeskHttp(request: IncidentRequest): Promise<Response> {
  return execute(async () => {
    const key = incident(request)
    await authorizePublicSafetyHandover(key, 'read')
    return readIncidentHandoverDesk(key, query(request, true))
  })
}
export function offerHandoverHttp(request: IncidentRequest): Promise<Response> {
  return execute(async () => {
    const key = incident(request)
    await authorizePublicSafetyHandover(key, 'write')
    query(request)
    return offerIncidentCoordination(key, await readHandoverBody(request))
  }, receipt => receipt.replayed ? 200 : 201)
}
export function decideHandoverHttp(request: IncidentRequest): Promise<Response> {
  return execute(async () => {
    const key = incident(request)
    await authorizePublicSafetyHandover(key, 'write')
    query(request)
    return decideIncidentHandover(key, await readHandoverBody(request))
  })
}
