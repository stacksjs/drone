import type { IncidentRequest } from '../access/http'
import type { ManagedListOptions } from './types'
import { PublicSafetyAccessError } from '../access/errors'
import { strictCanonicalInteger, strictIncidentQuery } from '../access/query'
import { assertIncidentDeadline, associateIncidentDeadline, incidentDeadline } from '../access/deadline'
import { execute, failure, privateHeaders, readBody } from '../access/http'
import { authorizePublicSafetyManaged } from './policy'
import { associateManagedDownload } from './download-deadline'
import { createPublicSafetyManagedDataset, listPublicSafetyManagedArtifacts, readPublicSafetyManagedArtifact, readPublicSafetyManagedArtifactFile, listPublicSafetyManagedArtifactEvents, reconcilePublicSafetyManagedArtifact } from './service'

function query(request: IncidentRequest, allowed: readonly string[]): Record<string, string> {
  return strictIncidentQuery(request.url, allowed, 'Invalid managed dataset query')
}
function integer(value: string | undefined, fallback: number, min: number, max: number): number {
  return strictCanonicalInteger(value, { name: 'cursor', fallback, min, max }, 'Invalid managed dataset cursor')
}
function incident(request: IncidentRequest): string { return request.getParam('incident') ?? '' }
function artifact(request: IncidentRequest): string { return request.getParam('artifact') ?? '' }

export async function createManagedDatasetHttp(request: IncidentRequest): Promise<Response> {
  try {
    const key = incident(request)
    await authorizePublicSafetyManaged(key, 'create')
    query(request, [])
    const receipt = await createPublicSafetyManagedDataset(key, await readBody(request, 8192))
    assertIncidentDeadline(receipt)
    const result = associateIncidentDeadline(Response.json(receipt, { status: receipt.replayed ? 200 : receipt.artifact.state === 'complete' ? 201 : 202, headers: privateHeaders }), incidentDeadline(receipt))
    assertIncidentDeadline(result)
    return result
  }
  catch (error) { return failure(error) }
}
export function listManagedArtifactsHttp(request: IncidentRequest): Promise<Response> {
  return execute(async () => {
    const key = incident(request)
    await authorizePublicSafetyManaged(key, 'read')
    const values = query(request, ['afterId', 'limit', 'requestId'])
    let options: ManagedListOptions
    if (Object.hasOwn(values, 'requestId')) {
      if (Object.hasOwn(values, 'afterId') || Object.hasOwn(values, 'limit')) throw new PublicSafetyAccessError(422, 'Request lookup cannot use pagination')
      options = { requestId: values.requestId! }
    }
    else options = { afterId: integer(values.afterId, 0, 0, 2147483647), limit: integer(values.limit, 100, 1, 100) }
    return listPublicSafetyManagedArtifacts(key, options)
  })
}
export function readManagedArtifactHttp(request: IncidentRequest): Promise<Response> {
  return execute(async () => {
    const key = incident(request)
    await authorizePublicSafetyManaged(key, 'read')
    query(request, [])
    return readPublicSafetyManagedArtifact(key, artifact(request))
  })
}
export function listManagedArtifactEventsHttp(request: IncidentRequest): Promise<Response> {
  return execute(async () => {
    const key = incident(request)
    await authorizePublicSafetyManaged(key, 'events')
    const values = query(request, ['after', 'limit'])
    return listPublicSafetyManagedArtifactEvents(key, artifact(request), { afterSequence: integer(values.after, 0, 0, 2147483647), limit: integer(values.limit, 100, 1, 100) })
  })
}
export function reconcileManagedArtifactHttp(request: IncidentRequest): Promise<Response> {
  return execute(async () => {
    const key = incident(request)
    await authorizePublicSafetyManaged(key, 'reconcile')
    query(request, [])
    return reconcilePublicSafetyManagedArtifact(key, artifact(request), await readBody(request, 8192))
  })
}
export async function readManagedArtifactFileHttp(request: IncidentRequest): Promise<Response> {
  try {
    const key = incident(request)
    await authorizePublicSafetyManaged(key, 'read')
    query(request, [])
    const id = integer(request.getParam('file') ?? '', 0, 1, 2147483647)
    const headOnly = request.method === 'HEAD'
    const download = await readPublicSafetyManagedArtifactFile(key, artifact(request), id, { headOnly })
    const allowedMime = ['application/json', 'image/png', 'application/octet-stream', 'text/plain; charset=utf-8']
    const contentLength = download.byteLength ?? download.bytes.byteLength
    if (!allowedMime.includes(download.mimeType) || download.filename.match(/^[a-z0-9._-]{1,128}$/i)?.[0] !== download.filename || download.filename === '.' || download.filename === '..' || contentLength > 32 * 1024 * 1024) throw new PublicSafetyAccessError(409, 'Managed dataset file is unavailable')
    // Native negotiation can encode these already verified bytes and remove the source length.
    const headers = { ...privateHeaders, 'Content-Type': download.mimeType, 'Content-Length': String(contentLength), 'Content-Disposition': `attachment; filename="${download.filename}"` }
    const body = headOnly ? null : download.bytes.buffer instanceof ArrayBuffer ? download.bytes as Uint8Array<ArrayBuffer> : new Uint8Array(download.bytes)
    const deadline = Date.parse(download.retainUntil)
    // No await or supplied callback after the final service result and this release-time check.
    if (!Number.isFinite(deadline) || Date.now() >= deadline) throw new PublicSafetyAccessError(404, 'Incident is unavailable')
    return associateManagedDownload(new Response(body, { status: 200, headers }), deadline)
  }
  catch (error) { return failure(error) }
}
