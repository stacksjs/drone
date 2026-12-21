import { join } from 'node:path'
import { createImageData, decode, encode } from 'ts-images'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { id, record } from '../agriculture/patrol-input'
import { pestHash } from '../agriculture/pests'
import { createCalibratedCamera } from '../camera/calibrated'
import { checkPng } from '../mapping/photo'
import type { VisionCalibration, VisionValidationSample } from '../vision/types'
import { payloadJson } from './bench'
import type { PayloadCaptureResult } from './capture'
import { fullStill } from './types'
import type { CameraPayloadDescriptor } from './types'

export function prepareStillCorrection(text: string, fullResolution = false) {
  const input = record(JSON.parse(text), 'calibration heldOut')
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
  async function render(capture: PayloadCaptureResult) {
    const snapshot = structuredClone(capture)
    check(snapshot.camera)
    if (pestHash(snapshot.jpeg) !== snapshot.sha256) throw new TypeError('Capture hash mismatch')
    const source = await decode(snapshot.jpeg)
    if (source.width !== width || source.height !== height || source.bitDepth !== 8 || source.data.length !== width * height * 4)
      throw new TypeError('Decoded image does not match the calibrated still mode')
    const output = createImageData(width, height, { hasAlpha: true, bitDepth: 8 })
    let masked = 0
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const point = camera.sourcePixel(x + 0.5, y + 0.5)
        const target = (y * width + x) * 4
        if (!point || point[0] >= width || point[1] >= height) {
          output.data[target + 3] = 0
          masked++
          continue
        }
        // Nearest neighbour preserves source codes and clipped channels for downstream screening.
        const offset = (Math.floor(point[1]) * width + Math.floor(point[0])) * 4
        output.data.set(source.data.subarray(offset, offset + 4), target)
      }
    }
    if (masked === width * height) throw new TypeError('No supported pixels')
    const png = await encode(output, 'png')
    checkPng(Buffer.from(png))
    const manifest = {
      profile: 'brown5-nearest-v1', width, height, masked, georeferenced: false, physicalAccuracyVerified: false,
      requestId: snapshot.requestId, jpegSha256: snapshot.sha256, captureSha256: pestHash(payloadJson(snapshot) + '\n'),
      calibrationSha256: pestHash(text), report: camera.report, imageSha256: pestHash(png),
    }
    return { manifest, png }
  }
  async function save(capture: PayloadCaptureResult, directory: string) {
    const { manifest, png } = await render(capture)
    const files = await writeCompletedArtifact(join(directory, 'corrected'), [
      { path: 'image.png', contents: png }, { path: 'calibration.json', contents: text },
    ], JSON.stringify(manifest) + '\n')
    return { ...files, image: join(files.directory, 'image.png'), ...manifest }
  }
  return { check, save, render, text }
}
