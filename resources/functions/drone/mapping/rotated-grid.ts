import type { VolumeXY } from '../volumes/types'
import type { CheckerImage } from './checker-centres'

// In a locally affine image each set of parallel grid lines satisfies
// x = centre + slope * y + pitch * index, with axes swapped for steep
// lines. Each transition between pixel centres brackets x within 0.5 px.
function fit(samples: number[]) {
  const n = samples.length / 3
  if (n < 16) return
  let first = 0, last = 0
  let sx = 0, sy = 0, sk = 0, xy = 0, xk = 0, yy = 0, yk = 0, kk = 0
  for (let i = 0; i < samples.length; i += 3) {
    const x = samples[i]!, y = samples[i + 1]!, k = samples[i + 2]!
    if (k === -4) first++
    if (k === 4) last++
    sx += x
    sy += y
    sk += k
    xy += x * y
    xk += x * k
    yy += y * y
    yk += y * k
    kk += k * k
  }
  if (first < 3 || last < 3) return
  xy -= sx * sy / n
  xk -= sx * sk / n
  yy -= sy * sy / n
  yk -= sy * sk / n
  kk -= sk * sk / n
  const det = yy * kk - yk * yk
  if (det < 1) return
  let slope = (xy * kk - xk * yk) / det
  let pitch = (xk * yy - xy * yk) / det
  let centre = (sx - slope * sy - pitch * sk) / n
  // Project the least-squares estimate onto the measurement intervals.
  // Scale y and k to keep all three parameters in pixel units.
  for (let pass = 0; pass < 64; pass++) {
    let worst = 0
    for (let i = 0; i < samples.length; i += 3) {
      const x = samples[i]!, y = samples[i + 1]!, k = samples[i + 2]!
      const error = x - centre - slope * y - pitch * k
      worst = Math.max(worst, Math.abs(error))
      if (Math.abs(error) <= .5) continue
      const change = (error - Math.sign(error) * .5) / (1 + y * y / 400 + k * k / 16)
      centre += change
      slope += change * y / 400
      pitch += change * k / 16
    }
    // A projection may have displaced an earlier line. Verify the final
    // parameters against every bracket with 0.01 px convergence tolerance.
    if (worst <= .51) {
      let valid = true
      for (let i = 0; i < samples.length; i += 3) {
        if (Math.abs(samples[i]! - centre - slope * samples[i + 1]! - pitch * samples[i + 2]!) > .51) {
          valid = false
          break
        }
      }
      if (valid) return { centre, slope }
    }
  }
}

export function rotatedGrid(image: CheckerImage, corners: VolumeXY[], left: number, top: number, right: number, bottom: number) {
  const { data, width, height } = image
  if (corners.length !== 4 || !Number.isInteger(left) || !Number.isInteger(top) || !Number.isInteger(right) || !Number.isInteger(bottom)
    || left < 1 || top < 1 || right + 1 >= width || bottom + 1 >= height || left >= right || top >= bottom) return
  // A rectangular outline with contradictory interior edges does not
  // warrant a rotation fit. Keep the original projected centre.
  if (corners.every(([x, y]) => (x === left + .5 || x === right + .5) && (y === top + .5 || y === bottom + .5))) return
  // The scanner already checked the interior. This fit additionally reads
  // one pixel beyond the outline on each side for the outer transitions.
  for (let j = top - 1; j <= bottom + 1; j++) for (let i = left - 1; i <= right + 1; i++) {
    if (data[4 * (j * width + i) + 3] !== 255) return
  }
  const cx = corners.reduce((sum, p) => sum + p[0], 0) / 4
  const cy = corners.reduce((sum, p) => sum + p[1], 0) / 4
  function axis(i: number) {
    const a = corners[i]!, b = corners[i + 1]!
    const dx = a[0] + b[0] - 2 * cx, dy = a[1] + b[1] - 2 * cy
    const length = Math.hypot(dx, dy)
    if (!Number.isFinite(length) || length < 1e-6) return null
    const scale = 8 / (length * (length + 1))
    return { x: dx * scale, y: dy * scale }
  }
  const a = axis(0), b = axis(1)
  if (!a || !b) return
  const [u, v] = Math.abs(a.x) > Math.abs(b.x) ? [a, b] : [b, a]
  function dark(p: number) {
    const i = p * 4
    return data[i]! + 2 * data[i + 1]! + data[i + 2]! < 512
  }
  // Use only the middle 40% of each estimated cell span. Near a
  // junction either family of lines could explain a colour change.
  const rows: number[] = [], columns: number[] = []
  for (let j = top; j <= bottom + 1; j++) for (let i = left; i <= right + 1; i++) {
    const p = j * width + i, x = i - cx, y = j - cy
    if (rows.length >= 3072 || columns.length >= 3072) return
    const colour = dark(p)
    if (colour !== dark(p - 1)) {
      const k = u.x * x + u.y * (y + .5), t = v.x * x + v.y * (y + .5)
      if (Math.abs(k) < 4.4 && Math.abs(t) < 4 && Math.abs(t - Math.round(t)) > .3)
        rows.push(x, y + .5, Math.round(k))
    }
    if (colour !== dark(p - width)) {
      const k = v.x * (x + .5) + v.y * y, t = u.x * (x + .5) + u.y * y
      if (Math.abs(k) < 4.4 && Math.abs(t) < 4 && Math.abs(t - Math.round(t)) > .3)
        columns.push(y, x + .5, Math.round(k))
    }
  }
  const horizontal = fit(rows), vertical = fit(columns)
  if (!horizontal || !vertical) return
  const det = 1 - horizontal.slope * vertical.slope
  if (det < .8) return
  const x = (horizontal.centre + horizontal.slope * vertical.centre) / det
  const y = vertical.centre + vertical.slope * x
  if (Math.hypot(x, y) <= 1) return { x: cx + x, y: cy + y }
}
