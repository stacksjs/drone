type Point = readonly [number, number]
type Shape = { paths: Point[][], path: string, endpoints: string }

// Local north-up overview only. Keep split lines separate across the date line.
export function fieldPlot(sites: { paths: Point[][] }[]): Shape[] {
  if (!sites.length) return []
  for (const site of sites) {
    if (!site.paths.length || site.paths.some(path => !path.length)) throw new TypeError('Invalid empty plot path')
    for (const path of site.paths) {
      for (const point of path) {
        if (!Array.isArray(point) || point.length !== 2) throw new TypeError('Invalid plot coordinate')
        const [lon, lat] = point
        if (typeof lon !== 'number' || typeof lat !== 'number' || !Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90)
          throw new RangeError('Invalid plot coordinate')
      }
    }
  }
  const [origin, latitude] = sites[0]!.paths[0]![0]!
  const aspect = Math.max(1e-6, Math.abs(Math.cos(latitude * Math.PI / 180)))
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  const shapes = sites.map(site => site.paths.map(path => path.map(([lon, lat]) => {
    const x = ((lon - origin + 540) % 360 - 180) * aspect
    const y = latitude - lat
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y)
    return { x, y }
  })))
  const scale = 288 / (Math.max(right - left, bottom - top) || 1)
  return shapes.map(shape => {
    const paths = shape.map(part => part.map(({ x, y }) =>
      [160 + (x - (left + right) / 2) * scale, 160 + (y - (top + bottom) / 2) * scale] as const))
    const path = paths.map(points => 'M' + points.join(' L') + (points.length === 1 ? ' h0' : '')).join(' ')
    const endpoints = paths[0]!.length === 1 ? '' : 'M' + paths[0]![0] + ' h0 M' + paths.at(-1)!.at(-1) + ' h0'
    return { paths, path, endpoints }
  })
}

function distance(x: number, y: number, [ax, ay]: Point, [bx, by]: Point) {
  const dx = bx - ax, dy = by - ay
  const lengthSquared = dx * dx + dy * dy
  const t = lengthSquared ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lengthSquared)) : 0
  return Math.hypot(x - ax - t * dx, y - ay - t * dy)
}

// Distances are in the same 320-unit viewBox as the rendered paths.
// Ambiguity is between sites, never between two parts of one fence span.
export function pickSite(shapes: Shape[], x: number, y: number) {
  let best = Infinity, other = Infinity, index = -1
  for (const [i, shape] of shapes.entries()) {
    let nearest = Infinity
    for (const part of shape.paths) {
      for (let j = 0; j < part.length; j++)
        nearest = Math.min(nearest, distance(x, y, part[j - 1] ?? part[j]!, part[j]!))
    }
    if (nearest < best) {
      other = best
      best = nearest
      index = i
    }
    else other = Math.min(other, nearest)
  }
  return best <= 12 && other - best > 2 ? index : null
}

export function tappedSite(shapes: Shape[], event: MouseEvent) {
  if (!(event.target instanceof Element)) return null
  const svg = event.target.closest('svg')
  const transform = svg?.getScreenCTM()
  if (!svg || !transform) return null
  const point = svg.createSVGPoint()
  point.x = event.clientX
  point.y = event.clientY
  let inverse: DOMMatrix
  try { inverse = transform.inverse() }
  catch { return null }
  const local = point.matrixTransform(inverse)
  return pickSite(shapes, local.x, local.y)
}
