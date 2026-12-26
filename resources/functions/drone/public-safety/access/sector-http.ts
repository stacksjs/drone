import type { SectorReceipt } from './sector-types'
import type { IncidentRequest } from './http'
import { strictIncidentQuery } from './query'
import { readHandoverBody } from './handover-http'
import { execute } from './http'
import { authorizePublicSafetySector } from './sector-policy'
import { changeIncidentSectorBoard, openIncidentSectorBoard, readIncidentSectorBoard } from './sectors'

const incident = (request: IncidentRequest) => request.getParam('incident') ?? ''
function noQuery(request: IncidentRequest) {
  strictIncidentQuery(request.url, [], 'Invalid sector query')
}
export function readSectorBoardHttp(request: IncidentRequest): Promise<Response> {
  return execute(async () => {
    await authorizePublicSafetySector(incident(request), 'read')
    noQuery(request)
    return readIncidentSectorBoard(incident(request))
  })
}
function command(request: IncidentRequest, work: (key: string, body: unknown) => Promise<SectorReceipt>): Promise<Response> {
  return execute(async () => {
    const key = incident(request)
    await authorizePublicSafetySector(key, 'write')
    noQuery(request)
    return work(key, await readHandoverBody(request))
  }, receipt => receipt.replayed ? 200 : 201)
}
export function openSectorBoardHttp(request: IncidentRequest) { return command(request, openIncidentSectorBoard) }
export function changeSectorBoardHttp(request: IncidentRequest) { return command(request, changeIncidentSectorBoard) }
