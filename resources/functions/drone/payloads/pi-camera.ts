import { isAbsolute, resolve } from 'node:path'
import { openCameraPayloadProcess } from './process'
import { PayloadCaptureError } from './types'
/** Exclusive still-camera acquisition. Stop the tracking camera session before opening this adapter. */
export async function openPiAiCameraPayload(options: { project?: string, fullResolution?: boolean, sessionId?: string } = {}) {
  if (process.platform !== 'linux') throw new PayloadCaptureError('device', 'Pi AI Camera capture requires Linux on the Pi')
  const worker = resolve(options.project ?? process.cwd(), 'resources/functions/drone/camera/imx500_worker.py')
  if (!await Bun.file(worker).exists()) throw new PayloadCaptureError('device', 'Camera worker unavailable; select the project directory')
  const python = process.env.DRONE_CAMERA_PYTHON ?? '/usr/bin/python3'
  if (!isAbsolute(python)) throw new PayloadCaptureError('invalid', 'DRONE_CAMERA_PYTHON must be an absolute path')
  return openCameraPayloadProcess({ command: [python, '-u', worker, '--payload',
    ...(options.fullResolution ? ['--full-still'] : [])], evidence: 'hardware', sessionId: options.sessionId, fullResolution: options.fullResolution })
}
