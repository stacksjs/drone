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
import { readBytes } from './photo'

function check(value: unknown): asserts value {
  if (!value) throw new TypeError('Invalid full still visit')
}

const textFile = (path: string, maxBytes = 65536) => readMissionFile(path, { maxBytes, preserveBom: true })

// Replay the original correction and check both files before any downstream use.
export async function verifyFullStill(root: string, frame: { directory: string, manifestSha256: string }) {
  const directory = join(root, id(frame.directory)), corrected = join(directory, 'corrected')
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
  const sourceBytes = jpeg.length + png.length + Buffer.byteLength(raw) + Buffer.byteLength(summary) + Buffer.byteLength(calibration)
  const { calibrationSha256, imageSha256, captureSha256, jpegSha256, masked } = replay.manifest
  return { data, metadata: { requestId, captureSha256, jpegSha256, calibrationSha256, imageSha256, masked,
    sourceBytes, jpegBytes: jpeg.length, pngBytes: png.length } }
}
