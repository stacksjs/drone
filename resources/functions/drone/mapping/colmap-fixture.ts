import type { VisionCalibration } from '../vision/types'
import type { Quaternion } from '../estimation/frames'
import type { SensorVector } from '../sensors/types'
import type { SurveyPose } from './types'
import { multiplyQuaternion, normalizeQuaternion, rotateBodyToNed, rotateNedToBody } from '../estimation/frames'

// For the fixed, instantaneous synthetic survey only. OPENCV has no k3.
export function colmapIntrinsics(camera: VisionCalibration) {
  const { intrinsics: i, output: { width, height, crop } } = camera
  if (camera.evidence !== 'synthetic' || i.distortion[4] !== 0) throw new Error('Unsupported survey calibration')
  const sx = width / crop[2], sy = height / crop[3]
  return [i.fx * sx, i.fy * sy, (i.cx - crop[0]) * sx, (i.cy - crop[1]) * sy, ...i.distortion.slice(0, 4)]
}

// COLMAP stores the world-to-optical rotation and t = -R C. C already includes the lever arm.
export function colmapPose(camera: VisionCalibration, pose: Pick<SurveyPose, 'quaternionWxyz' | 'cameraPositionM'>) {
  const q = normalizeQuaternion(multiplyQuaternion(pose.quaternionWxyz, camera.extrinsics.quaternionWxyz))
  const [w, x, y, z] = q
  const [x0, y0, z0] = rotateNedToBody(q, pose.cameraPositionM)
  return [w, -x, -y, -z, -x0, -y0, -z0] as const
}

type Pose = ReturnType<typeof colmapPose>

// In the first camera's axes the direction to the second camera is
// independent of the arbitrary origin, scale and orientation of a free model.
function bearing(from: Pose, to: Pose) {
  const [w, x, y, z, tx, ty, tz] = from
  const [a, b, c, d, u, v, s] = to
  const rotation: Quaternion = [w, x, y, z]
  const otherCentre = rotateNedToBody([a, b, c, d], [-u, -v, -s])
  const offset = rotateBodyToNed(rotation, otherCentre)
  const ray: SensorVector = [offset[0] + tx, offset[1] + ty, offset[2] + tz]
  const length = Math.hypot(...ray)
  if (!Number.isFinite(length) || length < 1e-10) throw new Error('Undefined camera baseline')
  return ray.map(value => value / length)
}

export function bearingErrorDeg(reference: [Pose, Pose], estimated: [Pose, Pose]) {
  const a = bearing(...reference), b = bearing(...estimated)
  const dot = a.reduce((sum, value, i) => sum + value * b[i]!, 0)
  return Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI
}

const STRICT_DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i
const STRICT_UINT = /^\d{1,16}$/

function parseDecimalToken(token: string): number {
  if (!STRICT_DECIMAL.test(token)) throw new Error('Invalid sparse point')
  const n = Number(token)
  if (!Number.isFinite(n)) throw new Error('Invalid sparse point')
  return n
}

function parseUintToken(token: string, errorMessage: string): number {
  if (!STRICT_UINT.test(token)) throw new Error(errorMessage)
  const n = Number(token)
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(errorMessage)
  return n
}

/** Independent flat-scene check. Count only images with a real point track. */
export function scoreFlatSurvey(text: string, imageIds: ReadonlySet<number>) {
  if (typeof text !== 'string' || text.length > 16 * 1024 * 1024 || Buffer.byteLength(text, 'utf8') > 16 * 1024 * 1024)
    throw new RangeError('Sparse survey input exceeds 16 MiB limit')
  const used = new Set<number>(), points = new Set<number>()
  const observations = new Set<string>()
  const errors: number[] = []
  let over10cm = 0, over10cmBelowOnePixel = 0
  let cursor = 0
  const length = text.length
  while (cursor <= length) {
    const next = text.indexOf('\n', cursor)
    const end = next === -1 ? length : next
    const rawLine = end > cursor && text.charCodeAt(end - 1) === 13 ? text.slice(cursor, end - 1) : text.slice(cursor, end)
    cursor = next === -1 ? length + 1 : next + 1
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const tokens = trimmed.split(/\s+/)
    if (tokens.length < 12 || tokens.length % 2) throw new Error('Invalid sparse point')
    const id = parseUintToken(tokens[0]!, 'Invalid sparse point')
    parseDecimalToken(tokens[1]!)
    parseDecimalToken(tokens[2]!)
    const z = parseDecimalToken(tokens[3]!)
    for (let rgb = 4; rgb <= 6; rgb++) {
      const channel = parseUintToken(tokens[rgb]!, 'Invalid sparse point')
      if (channel > 255) throw new Error('Invalid sparse point')
    }
    const error = parseDecimalToken(tokens[7]!)
    if (points.has(id) || error < 0) throw new Error('Invalid sparse point')
    points.add(id)
    const track = new Set<number>()
    for (let j = 8; j < tokens.length; j += 2) {
      const image = parseUintToken(tokens[j]!, 'Invalid sparse track')
      const index = parseUintToken(tokens[j + 1]!, 'Invalid sparse track')
      const key = image + ':' + index
      if (!imageIds.has(image) || observations.has(key))
        throw new Error('Invalid sparse track')
      observations.add(key)
      track.add(image)
      used.add(image)
    }
    if (track.size < 2) throw new Error('Point needs multiple views')
    const distance = Math.abs(z)
    errors.push(distance)
    if (distance > 0.1) {
      over10cm++
      if (error < 1) over10cmBelowOnePixel++
    }
  }
  if (!errors.length) throw new Error('No triangulated points')
  errors.sort((a, b) => a - b)
  const percentile = (fraction: number) => errors[Math.ceil(errors.length * fraction) - 1]!
  return {
    imagesWithTracks: used.size, imagesWithoutTracks: imageIds.size - used.size, points: errors.length,
    p50AbsDownM: percentile(0.5), p95AbsDownM: percentile(0.95), maxAbsDownM: percentile(1),
    over10cm, over10cmBelowOnePixel,
  }
}
