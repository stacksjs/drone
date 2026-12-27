import { rotateBodyToNed } from '../estimation/frames'
import type { Quaternion } from '../estimation/frames'
import type { SensorVector } from '../sensors/types'
import { fieldRay, intersectFieldRays } from './field-checks'

type PhotoPose = { rotation: Quaternion, translation: SensorVector }
type Mark = { name: string, x: number, y: number }
export const photoLimits = { cameras: 65536, images: 16777216, survey: 1048576 }

function requireValid(ok: boolean) {
  if (!ok) throw new Error('Invalid photo model or marks')
}

function decimal(value: string) {
  requireValid(/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value)))
  return Number(value)
}

function lines(text: string, bytes: number, preserveTrailingBlank = false) {
  requireValid(text.length <= bytes && !/[^\x20-\x7e\t\r\n]/.test(text))
  const normalized = preserveTrailingBlank ? text : text.replace(/\r?\n$/, '')
  const rows = normalized.split(/\r?\n/, 10001)
  requireValid(rows.length < 10001 && !rows.some(line => line.includes('\r')))
  const filtered = rows.filter(line => !line.startsWith('#'))
  if (preserveTrailingBlank && filtered.length % 2 === 1 && filtered.at(-1) === '') filtered.pop()
  return filtered
}

// Read a single shared SIMPLE_RADIAL camera and the pose half of each
// images.txt record. Feature coordinates are never treated as survey marks.
export function photoModel(cameraText: string, imageText: string) {
  const rows = lines(cameraText, photoLimits.cameras)
  const camera = rows[0]?.trim().split(/\s+/)
  if (!camera || rows.length !== 1 || camera.length !== 8 || camera[1] !== 'SIMPLE_RADIAL')
    throw new Error('Expected one SIMPLE_RADIAL camera')
  const [key, , w, h, focal, cx, cy, distortion] = camera
  const width = Number(w), height = Number(h)
  requireValid(/^[1-9]\d{0,9}$/.test(key!) && [w, h].every(n => /^[1-9]\d{0,4}$/.test(n!)))
  const parameters: [number, number, number, number] = [decimal(focal!), decimal(cx!), decimal(cy!), decimal(distortion!)]
  requireValid(parameters[0] > 0 && parameters[1] >= 0 && parameters[1] < width && parameters[2] >= 0 && parameters[2] < height)
  requireValid(imageText.length <= photoLimits.images && !/[^\x20-\x7e\t\r\n]/.test(imageText))
  const poses = new Map<string, PhotoPose>()
  const ids = new Set<string>()
  let cursor = 0
  let totalRows = 0
  let nonCommentCount = 0
  let pendingPoseLine: string | null = null
  const length = imageText.length
  while (cursor <= length) {
    const next = imageText.indexOf('\n', cursor)
    const end = next === -1 ? length : next
    const line = end > cursor && imageText.charCodeAt(end - 1) === 13 ? imageText.slice(cursor, end - 1) : imageText.slice(cursor, end)
    requireValid(!line.includes('\r'))
    cursor = next === -1 ? length + 1 : next + 1
    totalRows++
    requireValid(totalRows < 10001)
    if (line.startsWith('#')) continue
    if (nonCommentCount % 2 === 0) {
      pendingPoseLine = line
      nonCommentCount++
    }
    else {
      // Odd non-comment lines are POINTS2D feature lists; discard immediately without retaining in RAM.
      const poseLine = pendingPoseLine!
      pendingPoseLine = null
      nonCommentCount++
      requireValid(nonCommentCount <= 8192 && poseLine.length <= 1024)
      const fields = poseLine.trim().split(/\s+/)
      const id = fields[0]!, name = fields[9]!
      requireValid(fields.length === 10 && fields[8] === key && /^[1-9]\d{0,9}$/.test(id) && !ids.has(id)
        && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/.test(name) && !poses.has(name))
      const p = fields.slice(1, 8).map(decimal)
      const rotation: Quaternion = [p[0]!, p[1]!, p[2]!, p[3]!]
      requireValid(Math.abs(Math.hypot(...rotation) - 1) < 1e-8)
      ids.add(id)
      poses.set(name, { rotation, translation: [p[4]!, p[5]!, p[6]!] })
    }
  }
  // Allow a single trailing blank line after the final paired POINTS2D line.
  if (pendingPoseLine !== null) {
    requireValid(pendingPoseLine === '')
    nonCommentCount--
  }
  requireValid(nonCommentCount >= 6 && nonCommentCount <= 8192 && nonCommentCount % 2 === 0)
  return { width, height, parameters, poses }
}

export function measurePhotoMarks(model: ReturnType<typeof photoModel>, marks: Mark[]) {
  requireValid(marks.length >= 3 && marks.length <= 64 && new Set(marks.map(m => m.name)).size === marks.length)
  const rays = marks.map(({ name, x, y }) => {
    const pose = model.poses.get(name)
    if (!pose || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x >= model.width || y < 0 || y >= model.height) throw new Error('Unmatched photo mark')
    return { ...fieldRay(model.parameters, pose.rotation, pose.translation, [x, y]), rotation: pose.rotation }
  })
  const point = intersectFieldRays(rays)
  const pixels = rays.map(({ centre, rotation }, index) => {
    const [x, y, z] = rotateBodyToNed(rotation, [point[0] - centre[0], point[1] - centre[1], point[2] - centre[2]])
    const [f, cx, cy, k] = model.parameters
    const r2 = (x * x + y * y) / (z * z)
    requireValid(z > 0 && 1 + 3 * k * r2 > 0)
    const factor = f * (1 + k * r2) / z
    return Math.hypot(x * factor + cx - marks[index]!.x, y * factor + cy - marks[index]!.y)
  })
  requireValid(pixels.every(Number.isFinite))
  return { point, rmsPx: Math.hypot(...pixels) / Math.sqrt(pixels.length), maxPx: Math.max(...pixels) }
}
