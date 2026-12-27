import { isDeepStrictEqual } from 'node:util'
import { join } from 'node:path'
import { createImageData, decode, encode } from 'ts-images'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { id, record } from '../agriculture/patrol-input'
import { pestHash } from '../agriculture/pests'
import { createCalibratedCamera } from '../camera/calibrated'
import { checkPng } from '../mapping/photo'
import { parseStrictJson, utf8ByteLengthWithin } from '../shared/browser-files'
import { collectGarbageIfAvailable } from '../shared/gc'
import type { VisionCalibration, VisionValidationSample } from '../vision/types'
import { payloadJson } from './bench'
import type { PayloadCaptureResult } from './capture'
import { fullStill } from './types'
import type { CameraPayloadDescriptor } from './types'

export function prepareStillCorrection(text: string, fullResolution = false) {
  if (typeof text !== 'string' || !utf8ByteLengthWithin(text, 512 * 1024)) throw new TypeError('Invalid still calibration')
  const input = record(parseStrictJson(text), 'calibration heldOut')
  const camera = createCalibratedCamera(input.calibration as VisionCalibration, input.heldOut as VisionValidationSample[])
  const profile = camera.calibration
  const { width, height } = profile.output
  id(profile.id)
  const mode = fullResolution ? fullStill : { modeId: 'imx500-rgb888-640x480-15', width: 640, height: 480 }
  if (profile.evidence !== 'declared-bench' || profile.modeId !== mode.modeId
    || width !== mode.width || height !== mode.height) throw new TypeError('Expected measured calibration for ' + mode.modeId)
  if (fullResolution && (profile.intrinsics.width !== width || profile.intrinsics.height !== height
    || profile.output.crop.join(',') !== [0, 0, width, height].join(','))) throw new TypeError('Expected full sensor calibration')
  function check(device: CameraPayloadDescriptor) {
    if (device.deviceId !== profile.cameraId || device.width !== width || device.height !== height
      || device.driver !== 'pi-ai-camera' || device.evidence !== 'hardware') throw new TypeError('Calibration does not match camera')
  }
  // Calibration and output geometry are immutable within this closure.
  // Store byte offsets, never colour data. A negative entry marks a gap.
  function geometry() {
    const { offsets, masked } = camera.sourceOffsets()
    if (masked === width * height) throw new TypeError('No supported pixels')
    return { offsets, masked }
  }
  let lookup: ReturnType<typeof geometry> | undefined
  async function render(capture: PayloadCaptureResult, options: { owned?: boolean } = {}) {
    const { jpeg: rawJpeg, ...rest } = capture
    if (!(rawJpeg instanceof Uint8Array) || (typeof SharedArrayBuffer !== 'undefined' && rawJpeg.buffer instanceof SharedArrayBuffer))
      throw new TypeError('Capture image must be unshared bytes')
    const snapshot = { ...structuredClone(rest), jpeg: options.owned ? rawJpeg : new Uint8Array(rawJpeg) }
    check(snapshot.camera)
    if (pestHash(snapshot.jpeg) !== snapshot.sha256) throw new TypeError('Capture hash mismatch')
    let source: Awaited<ReturnType<typeof decode>> | undefined = await decode(snapshot.jpeg)
    if (source.width !== width || source.height !== height || source.bitDepth !== 8 || source.data.length !== width * height * 4)
      throw new TypeError('Decoded image does not match the calibrated still mode')
    // Release codec temporaries before allocating the next full raster.
    if (fullResolution) collectGarbageIfAvailable()
    const output = createImageData(width, height, { hasAlpha: true, bitDepth: 8 })
    const { offsets, masked } = lookup ??= geometry()
    {
      const sourceData = source.data
      for (let pixel = 0; pixel < offsets.length; pixel++) {
        const offset = offsets[pixel]!, target = pixel * 4
        if (offset < 0) output.data[target + 3] = 0
        else {
          // Nearest neighbour preserves source codes and clipped channels.
          for (let channel = 0; channel < 4; channel++) output.data[target + channel] = sourceData[offset + channel]!
        }
      }
    }
    source = undefined
    if (fullResolution) collectGarbageIfAvailable()
    const png = await encode(output, 'png')
    checkPng(Buffer.from(png.buffer, png.byteOffset, png.byteLength))
    const manifest = {
      profile: 'brown5-nearest-v1', width, height, masked, georeferenced: false, physicalAccuracyVerified: false,
      requestId: snapshot.requestId, jpegSha256: snapshot.sha256, captureSha256: pestHash(payloadJson(snapshot) + '\n'),
      calibrationSha256: pestHash(text), report: camera.report, imageSha256: pestHash(png),
    }
    return { manifest, png, raster: output }
  }
  async function save(capture: PayloadCaptureResult, directory: string, options: { owned?: boolean } = {}) {
    const { manifest, png } = await render(capture, options)
    const metadata = JSON.stringify(manifest) + '\n'
    const files = await writeCompletedArtifact(join(directory, 'corrected'), [
      { path: 'image.png', contents: png }, { path: 'calibration.json', contents: text },
    ], metadata, { owned: true })
    return { ...files, manifestSha256: pestHash(metadata), image: join(files.directory, 'image.png'), ...manifest }
  }
  return { check, save, render, text }
}

export function matchesCorrection(replay: Awaited<ReturnType<ReturnType<typeof prepareStillCorrection>['render']>>,
  manifest: Record<string, unknown>, png: Buffer) {
  // Linux and macOS can differ in the last bit of a residual norm.
  // Both runs must pass calibration. Keep all pixels, hashes, counts
  // and other report fields exact, including zero residuals.
  if (!manifest.report || typeof manifest.report !== 'object' || Array.isArray(manifest.report)) return false
  const report: Record<string, unknown> = { ...manifest.report }
  for (const key of ['maxErrorM', 'rmsErrorM'] as const) {
    const expected = replay.manifest.report[key], saved = report[key]
    if (typeof saved !== 'number' || !Number.isFinite(saved) || saved < 0 || Math.abs(saved - expected) > 2 * Number.EPSILON * expected) return false
    report[key] = expected
  }
  return isDeepStrictEqual(replay.manifest, { ...manifest, report }) && png.equals(replay.png)
}
