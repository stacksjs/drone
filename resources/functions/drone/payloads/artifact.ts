import type { prepareStillCorrection } from './rectify'
import type { createPayloadCaptureSession, PayloadCaptureResult } from './capture'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { writePrivateFile } from '@stacksjs/storage/private-file'
import { jpegDimensions } from './capture'
import { payloadJson } from './bench'
/** Exclusive new local directory. JSON is the completion marker; incomplete directories are retained for diagnosis. */
export async function savePayloadCapture(capture: PayloadCaptureResult, directory: string, options: { owned?: boolean } = {}) {
  const { jpeg: rawJpeg, ...rest } = capture
  if (!(rawJpeg instanceof Uint8Array) || (typeof SharedArrayBuffer !== 'undefined' && rawJpeg.buffer instanceof SharedArrayBuffer))
    throw new TypeError('Capture image must be unshared bytes')
  const jpeg = options.owned ? rawJpeg : new Uint8Array(rawJpeg)
  const snapshot = { ...structuredClone(rest), jpeg }
  const dimensions = jpegDimensions(jpeg, snapshot.camera)
  if (createHash('sha256').update(jpeg).digest('hex') !== snapshot.sha256 || jpeg.length > snapshot.camera.maxImageBytes || jpeg.length !== snapshot.byteLength || dimensions.width !== snapshot.camera.width || dimensions.height !== snapshot.camera.height) throw new TypeError('Capture image and manifest disagree')
  const target = resolve(directory)
  await mkdir(target, { mode: 0o700 })
  const parent = await open(dirname(target), constants.O_RDONLY | (constants.O_DIRECTORY ?? 0))
  try { await parent.sync() }
  finally { await parent.close() }
  await writePrivateFile(join(target, 'capture.jpg'), jpeg, { exclusive: true, syncDir: true })
  await writePrivateFile(join(target, 'capture.json'), `${payloadJson(snapshot)}\n`, { exclusive: true, syncDir: true })
  return { directory: target, image: join(target, 'capture.jpg'), manifest: join(target, 'capture.json'), sha256: snapshot.sha256 }
}

export async function captureSingleStill(session: ReturnType<typeof createPayloadCaptureSession>, output: string,
  correction?: ReturnType<typeof prepareStillCorrection> | null) {
  try {
    correction?.check(session.describe())
    const capture = await session.capture()
    session.close()
    const files = await savePayloadCapture(capture, output, { owned: true })
    const corrected = await correction?.save(capture, files.directory, { owned: true })
    const { command, capturedAtMs, clockUncertaintyMs, receivedAtMs, byteLength } = capture
    return { files: { ...files, corrected }, timing: { issuedAtMs: command.issuedAtMs, capturedAtMs,
      clockUncertaintyMs, receivedAtMs, jpegBytes: byteLength } }
  }
  finally { session.close() }
}
