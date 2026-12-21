import { id, int } from '../agriculture/patrol-input'
import type { registerPlane } from './registration'
import type { pestRoute } from '../agriculture/pests'

type Plane = ReturnType<typeof registerPlane>
type Route = ReturnType<typeof pestRoute>

// Keep only the held-out observations for the requested visit, never decoded frames.
export function joinMarks(plane: Plane) {
  return new Map(plane.checks.map(({ position }, index) =>
    [position.join(), { index, position, offset: plane.offsets[index]! }] as const))
}

export function reviewJoins(plan: Route, visitId: string, radiusMm: number, toleranceMm: number,
  sources: Uint8Array | Uint16Array, images: ReturnType<typeof joinMarks>[]) {
  id(visitId)
  int(radiusMm, 1, 500000)
  const { cellMm, samplesPerSide: scale } = plan
  const width = plan.width * scale
  if (sources.length !== width * plan.height * scale || images.length > 640) throw new TypeError('Invalid source raster')
  if (sources.some(source => source > images.length)) throw new TypeError('Invalid source number')
  const radius = radiusMm * scale

  function compare(first: number, second: number) {
    const marks = []
    for (const [key, a] of images[first]!) {
      const b = images[second]!.get(key)
      if (!b) continue
      marks.push({
        x: (a.position[0] - plan.westMm) * scale,
        y: (a.position[1] + plan.northMm) * scale,
        firstCheck: a.index, secondCheck: b.index,
        shiftMm: Math.hypot(a.offset.eastMm - b.offset.eastMm, a.offset.northMm - b.offset.northMm),
      })
    }
    marks.sort((a, b) => b.shiftMm - a.shiftMm)
    const worst = marks[0]
    return { first, second, marks, shared: marks.length, edges: 0, beyondReach: 0,
      firstBeyondReach: null as { column: number, row: number, across: 'right' | 'down' } | null,
      largest: worst ? { firstCheck: worst.firstCheck, secondCheck: worst.secondCheck, shiftMm: worst.shiftMm } : null,
      exceedsTolerance: !!worst && worst.shiftMm > toleranceMm }
  }
  const pairs = new Map<number, ReturnType<typeof compare>>()
  let edges = 0, beyondReach = 0
  function inspect(i: number, j: number, across: 'right' | 'down') {
    const a = sources[i]!, b = sources[j]!
    if (!a || !b || a === b) return
    const first = Math.min(a, b) - 1, second = Math.max(a, b) - 1
    const key = first * images.length + second
    let pair = pairs.get(key)
    if (!pair) {
      if (pairs.size >= 4096) throw new RangeError('Too many adjacent photo pairs')
      pair = compare(first, second)
      pairs.set(key, pair)
    }
    edges++
    pair.edges++
    const column = i % width, row = Math.floor(i / width)
    const x = column * cellMm, y = row * cellMm
    // Compare in scaled integer millimetres, including fractional raster pitches.
    // One shared location must reach both ends of the entire pixel edge.
    for (const mark of pair.marks) {
      const dx = Math.max(Math.abs(mark.x - x - cellMm), across === 'down' ? Math.abs(mark.x - x) : 0)
      const dy = Math.max(Math.abs(mark.y - y - cellMm), across === 'right' ? Math.abs(mark.y - y) : 0)
      if (dx <= radius && dy <= radius && dx * dx + dy * dy <= radius * radius) return
    }
    pair.firstBeyondReach ??= { column, row, across }
    pair.beyondReach++
    beyondReach++
  }
  for (let i = 0; i < sources.length; i++) {
    if (i % width + 1 < width) inspect(i, i + 1, 'right')
    if (i + width < sources.length) inspect(i, i + width, 'down')
  }
  const joins = Array.from(pairs.values(), pair => ({
    first: pair.first, second: pair.second, shared: pair.shared, edges: pair.edges, beyondReach: pair.beyondReach,
    firstBeyondReach: pair.firstBeyondReach, largest: pair.largest, exceedsTolerance: pair.exceedsTolerance,
  }))
  return { visitId, radiusMm, toleranceMm, edges, beyondReach, pairs: joins,
    pairsOverTolerance: joins.filter(row => row.exceedsTolerance).length, physicalAlignmentVerified: false }
}
