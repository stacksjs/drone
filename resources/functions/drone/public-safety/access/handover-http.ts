import type { IncidentRequest } from './http'
import { readTextBody, RequestBodyError } from '@stacksjs/router'
import { parseJsonText } from '@stacksjs/router/json'
import { assertIncidentDeadline, associateIncidentDeadline, incidentDeadline } from './deadline'
import { strictCanonicalInteger, strictIncidentQuery } from './query'
import { execute, failure, privateHeaders } from './http'
import { authorizePublicSafetyHandover } from './handover-policy'
import { decideIncidentHandover, offerIncidentCoordination, readIncidentHandoverDesk } from './handover'

export async function readHandoverBody(request: IncidentRequest): Promise<unknown> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') throw new RequestBodyError('Content-Type must be application/json', 415)
  const text = await readTextBody(new Request(request.url, { method: request.method, headers: request.headers, body: request.body ?? null }), 8192)
  try { return parseJsonText(text, { rejectDuplicateKeys: true }) }
  catch { throw new RequestBodyError('Send valid UTF-8 JSON', 400) }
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
export async function offerHandoverHttp(request: IncidentRequest): Promise<Response> {
  try {
    const key = incident(request)
    await authorizePublicSafetyHandover(key, 'write')
    query(request)
    const receipt = await offerIncidentCoordination(key, await readHandoverBody(request))
    assertIncidentDeadline(receipt)
    const response = associateIncidentDeadline(Response.json(receipt, { status: receipt.replayed ? 200 : 201, headers: privateHeaders }), incidentDeadline(receipt))
    assertIncidentDeadline(response)
    return response
  }
  catch (error) { return failure(error) }
}
export function decideHandoverHttp(request: IncidentRequest): Promise<Response> {
  return execute(async () => {
    const key = incident(request)
    await authorizePublicSafetyHandover(key, 'write')
    query(request)
    return decideIncidentHandover(key, await readHandoverBody(request))
  })
}
