import { lstat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { photoArchiveLimits, writeCompletedArtifact } from '../../artifacts/completed-directory'
import { id, int, record } from '../agriculture/patrol-input'
import { pestHash } from '../agriculture/pests'
import { readMissionFile } from '../missions/files'
import type { PayloadCaptureResult } from '../payloads/capture'
import { validateCameraDescriptor, validateCaptureAck, validateCaptureCommand } from '../payloads/capture'
import { matchesCorrection, prepareStillCorrection } from '../payloads/rectify'
import { fullStill } from '../payloads/types'
import { createMarkerScanner } from './coded-survey'
import { readBytes } from './photo'

function check(value: unknown): asserts value {
  if (!value) throw new TypeError('Invalid full still visit')
}

function digest(value: unknown) {
  check(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))
  return value
}

export function markerVisitPlan(text: string, sha256: string) {
  check(pestHash(text) === digest(sha256))
  const plan = record(JSON.parse(text), 'profile frames')
  check(plan.profile === 'field-6-visit-v1' && Array.isArray(plan.frames) && plan.frames.length > 0 && plan.frames.length <= 640)
  const names = new Set<string>(), manifests = new Set<string>()
  return plan.frames.map((item) => {
    const row = record(item, 'directory manifestSha256 expected')
    const directory = id(row.directory), manifestSha256 = digest(row.manifestSha256)
    check(!names.has(directory) && !manifests.has(manifestSha256))
    names.add(directory)
    manifests.add(manifestSha256)
    check(Array.isArray(row.expected) && row.expected.length <= 132)
    const expected = row.expected.map(code => int(code, 0, 607))
    check(new Set(expected).size === expected.length)
    return { directory, manifestSha256, expected }
  })
}

const textFile = (path: string, maxBytes = 65536) => readMissionFile(path, { maxBytes, preserveBom: true })

async function reviewFrame(root: string, frame: ReturnType<typeof markerVisitPlan>[number], scanner: ReturnType<typeof createMarkerScanner>) {
  const directory = join(root, frame.directory), corrected = join(directory, 'corrected')
  check((await lstat(directory)).isDirectory() && (await lstat(corrected)).isDirectory())
  const summary = await textFile(join(corrected, 'manifest.json'))
  check(pestHash(summary) === frame.manifestSha256)
  const saved = JSON.parse(summary)
  const raw = await textFile(join(directory, 'capture.json'))
  const calibration = await textFile(join(corrected, 'calibration.json'), 512 * 1024)
  check(saved.captureSha256 === pestHash(raw) && saved.calibrationSha256 === pestHash(calibration))
  const capture: PayloadCaptureResult = JSON.parse(raw)
  const { command, camera, capturedAtMs, acknowledgedAtMs, receivedAtMs, clockUncertaintyMs, exposureTimeUs, requestId } = capture
  validateCameraDescriptor(camera)
  check(capture.version === 1 && capture.physicalFlightEnabled === false && capture.association.status === 'unavailable'
    && capture.association.georeferenced === false && capture.association.pose === null && command.sequence === 1
    && requestId === camera.sessionId + ':1' && camera.maxImageBytes === fullStill.maxImageBytes)
  const correction = prepareStillCorrection(calibration, true)
  correction.check(camera)
  const jpeg = await readBytes(join(directory, 'capture.jpg'), fullStill.maxImageBytes, 16)
  const png = await readBytes(join(corrected, 'image.png'), photoArchiveLimits.single, 57)
  check(capture.byteLength === jpeg.length && capture.sha256 === pestHash(jpeg) && saved.imageSha256 === pestHash(png))
  validateCaptureCommand(command, camera, command.issuedAtMs)
  validateCaptureAck({ ...command, deviceId: camera.deviceId, evidence: camera.evidence, capturedAtMs, acknowledgedAtMs,
    clockUncertaintyMs, timestampReference: capture.timestampReference, sensorTimingCalibrated: capture.sensorTimingCalibrated,
    exposureTimeUs, width: camera.width, height: camera.height, jpeg }, command, camera, receivedAtMs)
  const replay = await correction.render({ ...capture, jpeg })
  check(matchesCorrection(replay, saved, png))
  const { data } = replay.raster
  check(data instanceof Uint8Array || data instanceof Uint8ClampedArray)
  const scan = scanner.scan({ width: fullStill.width, height: fullStill.height, data })
  const missing = scan.status === 'overloaded' ? null : frame.expected.filter(code => !scan.readings.some(reading => reading.code === code))
  const unexpected = [...new Set(scan.readings.map(r => r.code).filter(code => !frame.expected.includes(code)))]
  const discrepancy = !missing || scan.duplicates.length > 0 || missing.length > 0 || unexpected.length > 0
  const sourceBytes = jpeg.length + png.length + Buffer.byteLength(raw) + Buffer.byteLength(summary) + Buffer.byteLength(calibration)
  const { calibrationSha256, imageSha256, captureSha256, jpegSha256, masked } = replay.manifest
  return { ...frame, requestId, captureSha256, jpegSha256, calibrationSha256, imageSha256, masked,
    sourceBytes, jpegBytes: jpeg.length, pngBytes: png.length, ...scan, missing, unexpected, discrepancy }
}

// Separate still sessions have independent clocks. Never infer a route,
// exposure order, survey correspondence or cadence from the review order.
export async function reviewMarkerVisit(path: string, sha256: string, output: string) {
  const text = await textFile(path, 1024 * 1024)
  const plan = markerVisitPlan(text, sha256)
  const scanner = createMarkerScanner(fullStill.width, fullStill.height, 'field-6-v1')
  const requests = new Set<string>()
  const frames = []
  let sourceBytes = 0, readings = 0, discrepancies = 0
  for (const frame of plan) {
    const row = await reviewFrame(dirname(path), frame, scanner)
    check(!requests.has(row.requestId) && (!frames.length || frames[0]!.calibrationSha256 === row.calibrationSha256))
    requests.add(row.requestId)
    sourceBytes += row.sourceBytes
    readings += row.readings.length
    // Reserve room for all metadata and diagnostics in the completion manifest.
    check(readings <= 65536)
    if (row.discrepancy) discrepancies++
    frames.push(row)
    // Drop the large decoded rasters before allocating for the next capture.
    Bun.gc(true)
  }
  const report = { kind: 'field-6-visit-review-v1', planSha256: sha256, count: frames.length, sourceBytes, readings,
    discrepancies, scannerScratchBytes: scanner.scratchBytes, registrationAllowed: false, physicalAccuracyVerified: false,
    georeferenced: false, physicalFlightEnabled: false }
  const manifest = JSON.stringify({ ...report, frames }) + '\n'
  const files = await writeCompletedArtifact(output, [{ path: 'plan.json', contents: text }], manifest)
  return { ...report, ...files, manifestSha256: pestHash(manifest) }
}
