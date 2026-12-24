import type { SectorReceipt } from './sector-types'
import type { IncidentRequest } from './http'
import { assertIncidentDeadline, associateIncidentDeadline, incidentDeadline } from './deadline'
import { PublicSafetyAccessError } from './errors'
import { readHandoverBody } from './handover-http'
import { execute, failure, privateHeaders } from './http'
import { authorizePublicSafetySector } from './sector-policy'
import { changeIncidentSectorBoard, openIncidentSectorBoard, readIncidentSectorBoard } from './sectors'

const incident = (request: IncidentRequest) => request.getParam('incident') ?? ''
function noQuery(request: IncidentRequest) {
  if ([...new URL(request.url).searchParams.keys()].length) throw new PublicSafetyAccessError(422, 'Invalid sector query')
}
export function readSectorBoardHttp(request: IncidentRequest): Promise<Response> {
  return execute(async () => {
    await authorizePublicSafetySector(incident(request), 'read')
    noQuery(request)
    return readIncidentSectorBoard(incident(request))
  })
}
async function command(request: IncidentRequest, work: (key: string, body: unknown) => Promise<SectorReceipt>): Promise<Response> {
  try {
    const key = incident(request)
    await authorizePublicSafetySector(key, 'write')
    noQuery(request)
    const receipt = await work(key, await readHandoverBody(request))
    assertIncidentDeadline(receipt)
    const response = associateIncidentDeadline(Response.json(receipt, { status: receipt.replayed ? 200 : 201, headers: privateHeaders }), incidentDeadline(receipt))
    assertIncidentDeadline(response)
    return response
  }
  catch (error) { return failure(error) }
}
export function openSectorBoardHttp(request: IncidentRequest) { return command(request, openIncidentSectorBoard) }
export function changeSectorBoardHttp(request: IncidentRequest) { return command(request, changeIncidentSectorBoard) }
