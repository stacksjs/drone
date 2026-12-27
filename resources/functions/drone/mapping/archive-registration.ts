import { lstat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { id, int, record } from '../agriculture/patrol-input'
import { pestHash } from '../agriculture/pests'
import { readMissionFile } from '../missions/files'
import { payloadJson } from '../payloads/bench'
import { matchesCorrection, type prepareStillCorrection } from '../payloads/rectify'
import { fullStill } from '../payloads/types'
import { collectGarbageIfAvailable } from '../shared/gc'
import { FieldLogError, readFieldLog } from './field-log'
import { fullStillLens, readFullStill } from './full-still'
import { campaignPointRoles } from './photo'
import { registerPlane } from './registration'
import { stillIds } from './still-registration'
import { verifiedVisitIndex } from './visit-archive'

function check(ok: unknown): asserts ok {
  if (!ok) throw new FieldLogError('Check the linked visit archives, capture order, calibration and independent survey observations.')
}

interface Source {
  root: string
  directory: string
  manifestSha256: string
  source: string
  bytes: number
  sha256: string
}

// The worksheet supplies no filesystem paths. Every trigger comes from
// the whole pinned visit in original plan order, including non-winners.
export async function prepareArchivedRegistration(path: string, base: string, input: unknown, routeSha256: string, crs: string) {
  const form = record(input, 'profile routeSha256 geometry independence toleranceMm maxVisitSpanMs visits')
  check(form.profile === 'imx500-archive-log-v1' && form.routeSha256 === routeSha256
    && form.geometry === 'declared-flat-undistorted' && form.independence === 'declared-held-out'
    && Array.isArray(form.visits) && form.visits.length > 0 && form.visits.length <= 3)
  const toleranceMm = int(form.toleranceMm, 1, 1000000), maxVisitSpanMs = int(form.maxVisitSpanMs, 0, 86400000)
  const names = new Set<string>(), hashes = new Set<string>()
  let previous = -1
  const archives = form.visits.map(item => {
    const row = record(item, 'sequence visitId archiveSha256')
    const visitId = id(row.visitId), sequence = int(row.sequence, 0, 1000000), archiveSha256 = row.archiveSha256
    check(typeof archiveSha256 === 'string' && /^[a-f0-9]{64}$/.test(archiveSha256)
      && !names.has(visitId) && !hashes.has(archiveSha256) && (previous < 0 ? sequence === 0 : sequence > previous))
    previous = sequence
    names.add(visitId)
    hashes.add(archiveSha256)
    return { sequence, visitId, archiveSha256 }
  })
  const tables = []
  for (const [file, maxBytes] of [['exposures.csv', 384 * 1024], ['ground.csv', 8 * 1024 * 1024], ['marks.csv', 16 * 1024 * 1024]] as const) {
    const contents = await readMissionFile(join(dirname(path), file), { maxBytes, preserveBom: true })
    tables.push({ path: 'images/' + file, contents })
  }
  const log = readFieldLog(crs, tables[0]!.contents, tables[1]!.contents, tables[2]!.contents, 'full')
  const folder = join(base, 'visits')
  const folderBefore = await lstat(folder)
  check(!folderBefore.isSymbolicLink() && folderBefore.isDirectory())
  const sources = new Map<string, Source>()
  const visits = []
  let calibration: string | undefined, lastUtc = 0, sourceBytes = 0
  for (const { visitId, sequence, archiveSha256 } of archives) {
    const root = join(folder, visitId)
    const { receipt, frames } = await verifiedVisitIndex(root, archiveSha256)
    sourceBytes += receipt.sourceBytes
    const triggers = [], images = []
    for (const { directory, requestId, calibrationSha256, members } of frames) {
      calibration ??= calibrationSha256
      check(calibration === calibrationSha256)
      const member = (name: string) => members.find(m => m.path === name)!
      const manifestSha256 = member('corrected/manifest.json').sha256
      const { sha256: imageSha256, bytes } = member('corrected/image.png')
      const origin = { profile: 'imx500-full-still-v1', requestId, frameSha256: manifestSha256,
        calibrationSha256, captureSha256: member('capture.json').sha256, jpegSha256: member('capture.jpg').sha256 }
      const { captureId, triggerId } = stillIds(origin, imageSha256)
      const { exposureUtcMs: capturedAtMs, registration } = log.take(requestId, imageSha256)
      const name = captureId + '.png'
      check(capturedAtMs > lastUtc && !sources.has(name))
      lastUtc = capturedAtMs
      sources.set(name, { root, directory, manifestSha256, bytes, sha256: imageSha256, source: join(root, directory, 'corrected/image.png') })
      triggers.push({ captureId, triggerId, capturedAtMs, imageSha256, origin })
      images.push({ captureId, triggerId, capturedAtMs, registration })
    }
    visits.push({ visitId, sequence, triggers, images })
  }
  log.finish()
  check(calibration)
  const campaign = { profile: 'plane-archive-v1', routeSha256, geometry: form.geometry, independence: form.independence,
    calibrationId: 'c-' + calibration.slice(0, 62), toleranceMm, maxVisitSpanMs, visits }
  check(Buffer.byteLength(JSON.stringify(campaign)) <= 6 * 1024 * 1024)

  // A single immutable correction can serve consecutive byte-identical
  // inputs. Always reread the five files and validate the specific request,
  // mask, PNG and complete correction report. Never cache a decision or fit.
  type Replay = Awaited<ReturnType<ReturnType<typeof prepareStillCorrection>['render']>>
  let cached: Replay | undefined
  const checkRoles = campaignPointRoles(), lens = fullStillLens()
  async function readPhoto(name: string, hash: string, registration: unknown) {
    const file = sources.get(name)
    check(file && hash === file.sha256)
    const { capture, correction, jpeg, png, saved } = await readFullStill(file.root, file, lens)
    if (!cached || cached.manifest.jpegSha256 !== capture.sha256 || cached.manifest.calibrationSha256 !== saved.calibrationSha256) {
      cached = undefined
      collectGarbageIfAvailable()
      cached = await correction.render({ ...capture, jpeg })
    }
    const manifest = { ...cached.manifest, requestId: capture.requestId, captureSha256: pestHash(payloadJson(capture) + '\n') }
    check(matchesCorrection({ ...cached, manifest }, saved, png))
    const { width, height } = fullStill
    const plane = registerPlane(registration, width, height, toleranceMm)
    checkRoles(plane)
    const { data } = cached.raster
    check(data instanceof Uint8Array || data instanceof Uint8ClampedArray)
    const pixels = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    for (const point of [...plane.control, ...plane.checks]) {
      const [x, y] = point.pixel
      check(x < width && y < height && pixels[(Math.floor(y) * width + Math.floor(x)) * 4 + 3] === 255)
    }
    return { bytes: png, source: file.source, size: { width, height }, plane, raster: { data: pixels, width, height }, channels: 4 }
  }
  async function recheck() {
    cached = undefined
    collectGarbageIfAvailable()
    const folderAfter = await lstat(folder)
    check(!folderAfter.isSymbolicLink() && folderAfter.isDirectory() && folderAfter.dev === folderBefore.dev && folderAfter.ino === folderBefore.ino)
    for (const { visitId, archiveSha256 } of archives)
      await verifiedVisitIndex(join(folder, visitId), archiveSha256)
  }
  return { campaign, tables, archives, sourceBytes, sources, readPhoto, recheck }
}
