import { isAbsolute } from 'node:path'

export const defaultCameraPython = '/usr/bin/python3'

/**
 * Resolve the Python interpreter used for IMX500 workers and Pi readiness probes.
 * Empty/whitespace-only DRONE_CAMERA_PYTHON falls back to the system Python path;
 * non-absolute paths are rejected to prevent PATH-relative binary lookup.
 */
export function resolveCameraPython(raw: string | undefined = process.env.DRONE_CAMERA_PYTHON): string {
  const trimmed = raw?.trim()
  const python = trimmed || defaultCameraPython
  if (!isAbsolute(python)) throw new RangeError('DRONE_CAMERA_PYTHON must be an absolute path')
  return python
}
