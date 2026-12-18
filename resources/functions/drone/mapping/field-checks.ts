import { rotateBodyToNed, rotateNedToBody } from '../estimation/frames'
import type { Quaternion } from '../estimation/frames'
import type { SensorVector as Vec } from '../sensors/types'

type Ray = { centre: Vec, direction: Vec }
export type SurveyTarget = { id: string, model: Vec, reference: Vec }

function check(valid: boolean) {
  if (!valid) throw new Error('Invalid or degenerate field check geometry')
}
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const scale = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k, a[2] * k]
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
]

// COLMAP SIMPLE_RADIAL, world to optical pose. Restrict the inverse to
// the increasing branch so a folded lens cannot produce a second solution.
export function fieldRay(camera: [number, number, number, number], rotation: Quaternion, translation: Vec, pixel: [number, number]): Ray {
  const [f, cx, cy, k] = camera
  check([...camera, ...rotation, ...translation, ...pixel].every(Number.isFinite) && f > 0 && Math.abs(Math.hypot(...rotation) - 1) < 1e-8)
  const u = (pixel[0] - cx) / f, v = (pixel[1] - cy) / f
  const radius = Math.hypot(u, v)
  const project = (r: number) => r * (1 + k * r * r)
  let low = 0, high = k < 0 ? Math.min(4, Math.sqrt(-1 / (3 * k))) : 4
  check(radius < project(high))
  for (let i = 0; i < 56; i++) {
    const mid = (low + high) / 2
    if (project(mid) < radius) low = mid
    else high = mid
  }
  const factor = radius ? (low + high) / (2 * radius) : 1
  const direction = rotateNedToBody(rotation, [u * factor, v * factor, 1])
  return { centre: rotateNedToBody(rotation, scale(translation, -1)), direction: scale(direction, 1 / Math.hypot(...direction)) }
}

// Least squares closest point to all lines. A single ray only constrains
// displacement perpendicular to itself, with projector I - d dᵀ.
export function intersectFieldRays(rays: Ray[]): Vec {
  check(rays.length >= 3)
  const perpendicular = (v: Vec, d: Vec) => sub(v, scale(d, dot(v, d)))
  const project = (axis: Vec) => rays.reduce<Vec>((sum, { direction }) =>
    add(sum, perpendicular(axis, direction)), [0, 0, 0])
  const a = project([1, 0, 0]), b = project([0, 1, 0]), c = project([0, 0, 1])
  const det = dot(a, cross(b, c))
  check(det > rays.length ** 3 * 1e-6)
  const rhs = rays.reduce<Vec>((sum, { centre, direction }) => {
    check(Math.abs(dot(direction, direction) - 1) < 1e-8)
    return add(sum, perpendicular(centre, direction))
  }, [0, 0, 0])
  const point = scale([dot(rhs, cross(b, c)), dot(rhs, cross(c, a)), dot(rhs, cross(a, b))], 1 / det)
  check(point.every(Number.isFinite) && rays.every(ray => dot(sub(point, ray.centre), ray.direction) > 0))
  return point
}

// Jacobi rotations diagonalize the symmetric 4 by 4 Horn matrix. Select
// the largest algebraic eigenvalue, including for nearly planar targets.
function bestRotation(matrix: number[][]): Quaternion {
  const basis = matrix.map((row, i) => row.map((_, j): number => Number(i === j)))
  for (let iteration = 0; iteration < 96; iteration++) {
    let p = 0, q = 1
    for (let i = 0; i < 4; i++)
      for (let j = i + 1; j < 4; j++)
        if (Math.abs(matrix[i]![j]!) > Math.abs(matrix[p]![q]!)) { p = i; q = j }
    if (Math.abs(matrix[p]![q]!) < 1e-13) {
      const order = [0, 1, 2, 3].sort((a, b) => matrix[b]![b]! - matrix[a]![a]!)
      const first = order[0]!, next = order[1]!
      check(matrix[first]![first]! - matrix[next]![next]! > 1e-7)
      return basis.map(row => row[first]!) as Quaternion
    }
    const angle = Math.atan2(2 * matrix[p]![q]!, matrix[q]![q]! - matrix[p]![p]!) / 2
    const c = Math.cos(angle), s = Math.sin(angle)
    for (const row of [...matrix, ...basis]) {
      const x = row[p]!, y = row[q]!
      row[p] = c * x - s * y
      row[q] = s * x + c * y
    }
    for (let i = 0; i < 4; i++) {
      const x = matrix[p]![i]!, y = matrix[q]![i]!
      matrix[p]![i] = c * x - s * y
      matrix[q]![i] = s * x + c * y
    }
  }
  throw new Error('Field alignment did not converge')
}

function centred(points: Vec[]) {
  const sum = points.reduce<Vec>(add, [0, 0, 0])
  const centre = scale(sum, 1 / points.length)
  const offsets = points.map(p => sub(p, centre))
  const norm = Math.sqrt(offsets.reduce((n, p) => n + dot(p, p), 0))
  check(Number.isFinite(norm) && norm > 1e-9)
  return { centre, norm, unit: offsets.map(p => scale(p, 1 / norm)) }
}

// One proper rotation, uniform least-squares scale and translation per fold.
// Only controls contribute to centring, scale and orientation.
function fit(controls: SurveyTarget[]) {
  const a = centred(controls.map(p => p.model)), b = centred(controls.map(p => p.reference))
  const cov = (i: number, j: number) => a.unit.reduce((s, point, k) => s + point[i]! * b.unit[k]![j]!, 0)
  const xx = cov(0, 0), xy = cov(0, 1), xz = cov(0, 2)
  const yx = cov(1, 0), yy = cov(1, 1), yz = cov(1, 2)
  const zx = cov(2, 0), zy = cov(2, 1), zz = cov(2, 2)
  const rotation = bestRotation([
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, yy - xx - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, zz - xx - yy],
  ])
  const factor = b.norm / a.norm * a.unit.reduce((sum, v, i) => sum + dot(rotateBodyToNed(rotation, v), b.unit[i]!), 0)
  check(Number.isFinite(factor) && factor > 0)
  return (model: Vec) => add(b.centre, scale(rotateBodyToNed(rotation, sub(model, a.centre)), factor))
}

function score(targets: SurveyTarget[], predict: (target: SurveyTarget) => Vec) {
  const residuals = targets.map((target) => {
    const [eastM, northM, upM] = sub(predict(target), target.reference)
    check([eastM, northM, upM].every(Number.isFinite))
    return { id: target.id, eastM, northM, upM, horizontalM: Math.hypot(eastM, northM) }
  })
  const rms = (values: number[]) => Math.hypot(...values) / Math.sqrt(values.length)
  return { residuals, horizontalRmseM: rms(residuals.map(r => r.horizontalM)), elevationRmseM: rms(residuals.map(r => r.upM)) }
}

export function checkFieldTargets(targets: SurveyTarget[]) {
  check(targets.length >= 4 && targets.length <= 128 && new Set(targets.map(p => p.id)).size === targets.length)
  return score(targets, target => fit(targets.filter(other => other !== target))(target.model))
}

/** One common alignment. No check enters the fit, even when scoring a different check. */
export function checkHeldOutTargets(controls: SurveyTarget[], checks: SurveyTarget[]) {
  const all = [...controls, ...checks]
  check(controls.length >= 3 && checks.length > 0 && all.length <= 128)
  check(new Set(all.map(p => p.id)).size === all.length)
  check(new Set(all.map(p => p.reference.join(','))).size === all.length)
  check(new Set(all.map(p => p.model.join(','))).size === all.length)
  const predict = fit(controls)
  return { controls: score(controls, t => predict(t.model)), checks: score(checks, t => predict(t.model)) }
}
