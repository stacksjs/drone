import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { photoArchiveLimits } from '../../artifacts/completed-directory'
import { id } from '../agriculture/patrol-input'
import { pestHash } from '../agriculture/pests'
import { readMissionFile } from '../missions/files'
import type { PayloadCaptureResult } from '../payloads/capture'
import { validateCameraDescriptor, validateCaptureAck, validateCaptureCommand } from '../payloads/capture'
import { matchesCorrection, prepareStillCorrection } from '../payloads/rectify'
import { fullStill } from '../payloads/types'
import { parseJsonSafe } from '../shared/browser-files'
import { isPlainRecord } from '../shared/plain-data'
import { readBytes } from './photo'

const savedManifestKeys = ['profile', 'width', 'height', 'masked', 'georeferenced', 'physicalAccuracyVerified', 'requestId', 'jpegSha256', 'captureSha256', 'calibrationSha256', 'report', 'imageSha256'] as const
const captureMetadataKeys = ['version', 'requestId', 'camera', 'command', 'capturedAtMs', 'acknowledgedAtMs', 'receivedAtMs', 'clockUncertaintyMs', 'timestampReference', 'exposureTimeUs', 'sensorTimingCalibrated', 'association', 'sha256', 'byteLength', 'physicalFlightEnabled'] as const

function checkClosedRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  check(isPlainRecord(value))
  const own = Reflect.ownKeys(value)
  check(own.length === keys.length && keys.every(key => Object.hasOwn(value, key)))
  return value
}

function invalidFullStill(): never { throw new TypeError('Invalid full still visit') }
function check(value: unknown): asserts value {
  if (!value) invalidFullStill()
}

const textFile = (path: string, maxBytes = 65536) => readMissionFile(path, { maxBytes, preserveBom: true })

// Reuse only within one operation. Compare exact calibration bytes even
// when two profiles have the same camera ID and declared lens name.
export function fullStillLens() {
  let active: ReturnType<typeof prepareStillCorrection> | undefined
  return (text: string) => {
    if (active?.text !== text) active = prepareStillCorrection(text, true)
    return active
  }
}

// Read the pinned acquisition without decoding or regenerating the image.
export async function readFullStill(root: string, frame: { directory: string, manifestSha256: string }, lens = fullStillLens()) {
  const directory = join(root, id(frame.directory)), corrected = join(directory, 'corrected')
  const dirBefore = await lstat(directory), corrBefore = await lstat(corrected)
  check(!dirBefore.isSymbolicLink() && dirBefore.isDirectory() && !corrBefore.isSymbolicLink() && corrBefore.isDirectory())
  const summary = await textFile(join(corrected, 'manifest.json'))
  check(pestHash(summary) === frame.manifestSha256)
  const saved = checkClosedRecord(parseJsonSafe(summary, invalidFullStill), savedManifestKeys)
  const raw = await textFile(join(directory, 'capture.json'))
  const calibration = await textFile(join(corrected, 'calibration.json'), 512 * 1024)
  const captureHash = pestHash(raw), calibrationHash = pestHash(calibration)
  check(saved.captureSha256 === captureHash && saved.calibrationSha256 === calibrationHash)
  const parsedCapture = checkClosedRecord(parseJsonSafe(raw, invalidFullStill), captureMetadataKeys)
  check(isPlainRecord(parsedCapture.command) && isPlainRecord(parsedCapture.camera) && isPlainRecord(parsedCapture.association))
  const capture = parsedCapture as unknown as PayloadCaptureResult
  const { command, camera, capturedAtMs, acknowledgedAtMs, receivedAtMs, clockUncertaintyMs, exposureTimeUs, requestId } = capture
  validateCameraDescriptor(camera)
  check(capture.version === 1 && capture.physicalFlightEnabled === false && capture.association.status === 'unavailable'
    && capture.association.georeferenced === false && capture.association.pose === null && command.sequence === 1
    && requestId === camera.sessionId + ':1' && camera.maxImageBytes === fullStill.maxImageBytes)
  const correction = lens(calibration)
  correction.check(camera)
  const jpeg = await readBytes(join(directory, 'capture.jpg'), fullStill.maxImageBytes, 16)
  const png = await readBytes(join(corrected, 'image.png'), photoArchiveLimits.single, 57)
  const dirAfter = await lstat(directory), corrAfter = await lstat(corrected)
  check(!dirAfter.isSymbolicLink() && dirAfter.isDirectory() && dirAfter.dev === dirBefore.dev && dirAfter.ino === dirBefore.ino
    && !corrAfter.isSymbolicLink() && corrAfter.isDirectory() && corrAfter.dev === corrBefore.dev && corrAfter.ino === corrBefore.ino)
  const pngHash = pestHash(png)
  check(capture.byteLength === jpeg.length && capture.sha256 === pestHash(jpeg) && saved.imageSha256 === pngHash)
  validateCaptureCommand(command, camera, command.issuedAtMs)
  validateCaptureAck({ ...command, deviceId: camera.deviceId, evidence: camera.evidence, capturedAtMs, acknowledgedAtMs,
    clockUncertaintyMs, timestampReference: capture.timestampReference, sensorTimingCalibrated: capture.sensorTimingCalibrated,
    exposureTimeUs, width: camera.width, height: camera.height, jpeg }, command, camera, receivedAtMs)
  check(saved.profile === 'brown5-nearest-v1' && saved.requestId === requestId && saved.jpegSha256 === capture.sha256
    && saved.width === fullStill.width && saved.height === fullStill.height && saved.georeferenced === false
    && saved.physicalAccuracyVerified === false && typeof saved.masked === 'number' && Number.isSafeInteger(saved.masked) && saved.masked >= 0
    && saved.masked < fullStill.width * fullStill.height)
  const verifiedSaved = saved as {
    profile: string
    width: number
    height: number
    masked: number
    georeferenced: boolean
    physicalAccuracyVerified: boolean
    requestId: string
    jpegSha256: string
    captureSha256: string
    calibrationSha256: string
    report: Record<string, unknown>
    imageSha256: string
  }
  const members = [
    { path: 'capture.json', bytes: Buffer.byteLength(raw), sha256: captureHash },
    { path: 'capture.jpg', bytes: jpeg.length, sha256: capture.sha256 },
    { path: 'corrected/calibration.json', bytes: Buffer.byteLength(calibration), sha256: calibrationHash },
    { path: 'corrected/image.png', bytes: png.length, sha256: pngHash },
    { path: 'corrected/manifest.json', bytes: Buffer.byteLength(summary), sha256: frame.manifestSha256 },
  ]
  const sourceBytes = members.reduce((sum, member) => sum + member.bytes, 0)
  return { capture, correction, jpeg, saved: verifiedSaved, png, sourceBytes, members }
}

// Replay the original correction and check both files before any downstream use.
export async function verifyFullStill(root: string, frame: { directory: string, manifestSha256: string }, lens = fullStillLens()) {
  const { capture, correction, jpeg, saved, png, sourceBytes, members } = await readFullStill(root, frame, lens)
  const { requestId } = capture
  const replay = await correction.render({ ...capture, jpeg })
  check(matchesCorrection(replay, saved, png))
  const { data } = replay.raster
  check(data instanceof Uint8Array || data instanceof Uint8ClampedArray)
  const { calibrationSha256, imageSha256, captureSha256, jpegSha256, masked } = replay.manifest
  return { data, members, sessionId: capture.camera.sessionId, timing: {
    issuedAtMs: capture.command.issuedAtMs, capturedAtMs: capture.capturedAtMs, receivedAtMs: capture.receivedAtMs,
    clockUncertaintyMs: capture.clockUncertaintyMs, jpegBytes: jpeg.length,
  }, metadata: { requestId, captureSha256, jpegSha256, calibrationSha256, imageSha256, masked,
    sourceBytes, jpegBytes: jpeg.length, pngBytes: png.length } }
}
