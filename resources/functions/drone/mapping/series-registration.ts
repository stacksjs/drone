import { basename, dirname, join, resolve } from 'node:path'
import { photoArchiveLimits } from '../../artifacts/completed-directory'
import { id, int, record } from '../agriculture/patrol-input'
import { pestHash, pestRoute } from '../agriculture/pests'
import { readMissionFile } from '../missions/files'
import { loadFieldLog, requestPattern } from './field-log'
import { verifyBenchSeries } from './bench-series'

function invalid(): never { throw new TypeError('Invalid camera series registration') }

async function checkedSeries(route: string, directory: string, digest: string) {
  const { routeSha256 } = pestRoute(await readMissionFile(route, { maxBytes: 32768, preserveBom: true }))
  const name = id(basename(resolve(directory)))
  const checked = await verifyBenchSeries(directory, digest, true)
  return { name, routeSha256, checked }
}

export async function seriesCatalog(route: string, directory: string, digest: string) {
  const { name, checked } = await checkedSeries(route, directory, digest)
  const lines = ['requestId,imageSha256,photo']
  for (const frame of checked.frames) {
    if (!requestPattern.test(frame.requestId)) invalid()
    lines.push([frame.requestId, frame.imageSha256, name + '/' + frame.name + '/image.png'].join(','))
  }
  return lines.join('\n')
}

export async function seriesWorksheet(route: string, directory: string, digest: string, bulk = false) {
  const { name, routeSha256, checked } = await checkedSeries(route, directory, digest)
  if (bulk && checked.frames.some(frame => !requestPattern.test(frame.requestId))) invalid()
  const frames = checked.frames.map(frame => ({
    requestId: frame.requestId, frameSha256: frame.manifestSha256, exposureUtcMs: null, registration: null,
  }))
  const series = { directory: name, indexSha256: digest, healthReview: checked.health?.reviewRequired ?? null, ...(bulk ? {} : { frames }) }
  return { profile: bulk ? 'imx500-field-log-v1' : 'imx500-registration-v1', routeSha256, geometry: null, independence: null,
    toleranceMm: null, maxVisitSpanMs: null, visits: [{ sequence: 0, visitId: 'visit-0', series: [series] }] }
}

function digest(value: unknown) {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) invalid()
  return value
}

// Stable identifiers let an archived map point back to a separately retained
// series without recording absolute paths or opening a series during replay.
export function seriesIds(value: unknown) {
  const origin = record(value, 'indexSha256 frameSha256 sequence requestId calibrationSha256 healthReview')
  const index = digest(origin.indexSha256), frame = digest(origin.frameSha256)
  const sequence = int(origin.sequence, 1, 256)
  if (typeof origin.requestId !== 'string' || origin.requestId.length > 260 || !origin.requestId.endsWith(':' + sequence)
    || !(origin.healthReview === null || typeof origin.healthReview === 'boolean')) invalid()
  return { captureId: 'f-' + frame.slice(0, 62), calibrationId: 'c-' + digest(origin.calibrationSha256).slice(0, 62),
    triggerId: 's-' + pestHash(JSON.stringify([index, sequence, origin.requestId])).slice(0, 62) }
}

function worksheetEntry(raw: unknown, requestId: string, frameSha256: string) {
  const answer = record(raw, 'requestId frameSha256 exposureUtcMs registration')
  if (answer.requestId !== requestId || answer.frameSha256 !== frameSha256) invalid()
  return answer
}

export async function prepareSeriesRegistration(path: string, input: unknown, routeSha256: string, crs: string) {
  const form = record(input, 'profile routeSha256 geometry independence toleranceMm maxVisitSpanMs visits')
  const bulk = form.profile === 'imx500-field-log-v1'
  if ((!bulk && form.profile !== 'imx500-registration-v1') || form.routeSha256 !== routeSha256
    || form.geometry !== 'declared-flat-undistorted' || form.independence !== 'declared-held-out'
    || !Array.isArray(form.visits) || !form.visits.length || form.visits.length > 64) invalid()
  const toleranceMm = int(form.toleranceMm, 1, 1000000), maxVisitSpanMs = int(form.maxVisitSpanMs, 0, 86400000)
  const log = bulk ? await loadFieldLog(dirname(path), crs) : undefined
  const paths = new Map<string, string>(), requests = new Set<string>(), indices = new Set<string>(), seenVisits = new Set<string>()
  const visits = []
  let calibration: string | undefined, lastUtc = 0, previousSequence = -1
  for (const item of form.visits) {
    const visit = record(item, 'visitId sequence series')
    const visitId = id(visit.visitId), sequence = int(visit.sequence, 0, 1000000)
    if (seenVisits.has(visitId) || (previousSequence < 0 ? sequence !== 0 : sequence <= previousSequence)) invalid()
    seenVisits.add(visitId)
    previousSequence = sequence
    if (!Array.isArray(visit.series) || !visit.series.length) invalid()
    const triggers = [], images = []
    for (const segment of visit.series) {
      const row = record(segment, log ? 'directory indexSha256 healthReview' : 'directory indexSha256 healthReview frames')
      const directory = join(dirname(path), id(row.directory)), indexSha256 = digest(row.indexSha256)
      if (indices.has(indexSha256) || images.length >= 640 || paths.size >= photoArchiveLimits.photos) invalid()
      const answers = row.frames
      if (!log && (!Array.isArray(answers) || answers.length < 2 || answers.length > 256)) invalid()
      indices.add(indexSha256)
      const checked = await verifyBenchSeries(directory, indexSha256, true)
      calibration ??= checked.calibrationSha256
      const healthReview = checked.health?.reviewRequired ?? null
      if (images.length + checked.count > 640 || paths.size + checked.count > photoArchiveLimits.photos
        || (Array.isArray(answers) && answers.length !== checked.count)
        || calibration !== checked.calibrationSha256 || row.healthReview !== healthReview) invalid()
      // The declared UTC samples must admit one local-to-UTC translation
      // per session, allowing measured uncertainty and millisecond rounding.
      let low = -Infinity, high = Infinity
      for (const [i, frame] of checked.frames.entries()) {
        const answer = log
          ? log.take(frame.requestId, frame.imageSha256)
          : worksheetEntry(Array.isArray(answers) && answers[i], frame.requestId, frame.manifestSha256)
        if (requests.has(frame.requestId) || !answer.registration) invalid()
        requests.add(frame.requestId)
        const capturedAtMs = int(answer.exposureUtcMs, 1000000000000, 9999999999999)
        const shift = capturedAtMs - frame.capturedAtMs, allowance = frame.uncertaintyMs + 0.5
        low = Math.max(low, shift - allowance)
        high = Math.min(high, shift + allowance)
        if (low > high || capturedAtMs <= lastUtc) invalid()
        lastUtc = capturedAtMs
        const origin = { indexSha256, frameSha256: frame.manifestSha256, sequence: i + 1,
          requestId: frame.requestId, calibrationSha256: calibration, healthReview }
        const { captureId, triggerId } = seriesIds(origin)
        const filename = captureId + '.png'
        if (paths.has(filename)) invalid()
        paths.set(filename, join(directory, frame.name, 'image.png'))
        triggers.push({ captureId, triggerId, capturedAtMs, imageSha256: frame.imageSha256, origin })
        images.push({ captureId, triggerId, capturedAtMs, registration: answer.registration })
      }
    }
    visits.push({ sequence, visitId, triggers, images })
  }
  log?.finish()
  if (!calibration) invalid()
  const text = JSON.stringify({ profile: 'plane-registration-v2', routeSha256, geometry: form.geometry, independence: form.independence,
    calibrationId: 'c-' + calibration.slice(0, 62), toleranceMm, maxVisitSpanMs, visits }) + '\n'
  if (Buffer.byteLength(text) > 6 * 1024 * 1024) invalid()
  return { text, paths }
}
