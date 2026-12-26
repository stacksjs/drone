import { dirname, join } from 'node:path'
import { id, int, record } from '../agriculture/patrol-input'
import { pestHash } from '../agriculture/pests'
import { fullStill } from '../payloads/types'
import { collectGarbageIfAvailable } from '../shared/gc'
import { FieldLogError, loadFieldLog, requestPattern } from './field-log'
import { fullStillLens, verifyFullStill } from './full-still'
import { widePixelLimit } from './photo'

export const stillCampaignLimit = Math.floor(widePixelLimit / (fullStill.width * fullStill.height))

function check(ok: unknown): asserts ok {
  if (!ok) throw new FieldLogError('Check full still receipts, calibration, field logs and visit order.')
}

function digest(value: unknown) {
  check(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))
  return value
}

// Keep the acquisition link when replaying a portable archive without access
// to the private original directories. No filename or camera path is trusted.
export function stillIds(value: unknown, imageSha256: unknown) {
  const origin = record(value, 'profile requestId frameSha256 calibrationSha256 captureSha256 jpegSha256')
  check(origin.profile === 'imx500-full-still-v1' && typeof origin.requestId === 'string'
    && requestPattern.test(origin.requestId) && origin.requestId.endsWith(':1'))
  const frame = digest(origin.frameSha256), calibration = digest(origin.calibrationSha256)
  const key = [origin.requestId, frame, calibration, digest(origin.captureSha256), digest(origin.jpegSha256), digest(imageSha256)]
  return { captureId: 'f-' + frame.slice(0, 62), calibrationId: 'c-' + calibration.slice(0, 62),
    triggerId: 't-' + pestHash(JSON.stringify(key)).slice(0, 62) }
}

export function stillWorksheet(input: unknown, routeSha256: string) {
  const form = record(input, 'profile routeSha256 geometry independence toleranceMm maxVisitSpanMs visits')
  check(form.profile === 'imx500-still-log-v1' && form.routeSha256 === routeSha256
    && form.geometry === 'declared-flat-undistorted' && form.independence === 'declared-held-out'
    && Array.isArray(form.visits) && form.visits.length > 0 && form.visits.length <= 64)
  const directories = new Set<string>(), manifests = new Set<string>(), names = new Set<string>()
  let previous = -1
  const visits = form.visits.map((item) => {
    const visit = record(item, 'sequence visitId frames')
    const visitId = id(visit.visitId), sequence = int(visit.sequence, 0, 1000000)
    check(!names.has(visitId) && (previous < 0 ? sequence === 0 : sequence > previous)
      && Array.isArray(visit.frames) && visit.frames.length > 0)
    names.add(visitId)
    previous = sequence
    if (directories.size + visit.frames.length > stillCampaignLimit)
      throw new FieldLogError('Full still registration allows at most ' + stillCampaignLimit + ' frames across all visits.')
    const frames = visit.frames.map((entry) => {
      const row = record(entry, 'directory manifestSha256')
      const directory = id(row.directory), manifestSha256 = digest(row.manifestSha256)
      check(!directories.has(directory) && !manifests.has(manifestSha256))
      directories.add(directory)
      manifests.add(manifestSha256)
      return { directory, manifestSha256 }
    })
    return { visitId, sequence, frames }
  })
  return { toleranceMm: int(form.toleranceMm, 1, 1000000), maxVisitSpanMs: int(form.maxVisitSpanMs, 0, 86400000), visits }
}

export async function prepareStillRegistration(path: string, input: unknown, routeSha256: string, crs: string) {
  const form = stillWorksheet(input, routeSha256)
  const root = dirname(path), log = await loadFieldLog(root, crs, 'full')
  const paths = new Map<string, string>(), lens = fullStillLens()
  const visits = []
  let calibration: string | undefined, lastUtc = 0
  for (const visit of form.visits) {
    const triggers = [], images = []
    for (const frame of visit.frames) {
      const { metadata } = await verifyFullStill(root, frame, lens)
      const { requestId, imageSha256, calibrationSha256, captureSha256, jpegSha256 } = metadata
      calibration ??= calibrationSha256
      check(calibration === calibrationSha256)
      // Each exposure has a new session clock. Only independent UTC observations
      // order frames. No detector readings enter the survey correspondence table.
      const { exposureUtcMs: capturedAtMs, registration } = log.take(requestId, imageSha256)
      check(capturedAtMs > lastUtc)
      lastUtc = capturedAtMs
      const origin = { profile: 'imx500-full-still-v1', requestId, frameSha256: frame.manifestSha256,
        calibrationSha256, captureSha256, jpegSha256 }
      const { captureId, triggerId } = stillIds(origin, imageSha256)
      const name = captureId + '.png'
      check(!paths.has(name))
      paths.set(name, join(root, frame.directory, 'corrected', 'image.png'))
      triggers.push({ captureId, triggerId, capturedAtMs, imageSha256, origin })
      images.push({ captureId, triggerId, capturedAtMs, registration })
      collectGarbageIfAvailable()
    }
    visits.push({ sequence: visit.sequence, visitId: visit.visitId, triggers, images })
  }
  log.finish()
  check(calibration)
  const text = JSON.stringify({ profile: 'plane-registration-v2', routeSha256, geometry: 'declared-flat-undistorted',
    independence: 'declared-held-out', calibrationId: 'c-' + calibration.slice(0, 62), toleranceMm: form.toleranceMm,
    maxVisitSpanMs: form.maxVisitSpanMs, visits }) + '\n'
  check(Buffer.byteLength(text) <= 6 * 1024 * 1024)
  return { text, paths }
}
