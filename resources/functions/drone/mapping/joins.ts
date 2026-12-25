import { id, int } from '../agriculture/patrol-input'
import type { registerPlane } from './registration'
import type { pestRoute } from '../agriculture/pests'
import type { VolumeXY } from '../volumes/types'

type Plane = ReturnType<typeof registerPlane>
type Route = ReturnType<typeof pestRoute>

// Keep only the held-out observations for the requested visit, never decoded frames.
export function joinMarks(plane: Plane) {
  return new Map(plane.checks.map(({ position }, index) =>
    [position.join(), { index, position, offset: plane.offsets[index]! }] as const))
}

/** Held-out marks from the visits before the requested one, by surveyed location. */
export type EarlierMarks = Map<string, { visitId: string, eastMm: number, northMm: number }[]>
export function addEarlierMarks(earlier: EarlierMarks, visitId: string, plane: Plane) {
  for (const [key, { offset }] of joinMarks(plane)) {
    let list = earlier.get(key)
    if (!list) {
      list = []
      earlier.set(key, list)
    }
    list.push({ visitId, eastMm: offset.eastMm, northMm: offset.northMm })
  }
}

export function reviewJoins(plan: Route, visitId: string, radiusMm: number, toleranceMm: number,
  sources: Uint8Array | Uint16Array, images: ReturnType<typeof joinMarks>[], earlier: EarlierMarks = new Map()) {
  id(visitId)
  int(radiusMm, 1, 500000)
  const { cellMm, samplesPerSide: scale } = plan
  const width = plan.width * scale
  if (sources.length !== width * plan.height * scale || images.length > 640) throw new TypeError('Invalid source raster')
  if (sources.some(source => source > images.length)) throw new TypeError('Invalid source number')
  const radius = radiusMm * scale

  const place = (position: VolumeXY) => ({ x: (position[0] - plan.westMm) * scale, y: (position[1] + plan.northMm) * scale })
  // One mark must reach both ends of the entire pixel edge, in scaled integer millimetres.
  function reaches(mark: { x: number, y: number }, x: number, y: number, across: 'right' | 'down') {
    const dx = Math.max(Math.abs(mark.x - x - cellMm), across === 'down' ? Math.abs(mark.x - x) : 0)
    const dy = Math.max(Math.abs(mark.y - y - cellMm), across === 'right' ? Math.abs(mark.y - y) : 0)
    return dx <= radius && dy <= radius && dx * dx + dy * dy <= radius * radius
  }
  const atJoins = new Map<string, { image: number, check: number, eastMm: number, northMm: number }>()
  function compare(first: number, second: number) {
    const marks = []
    for (const [key, a] of images[first]!) {
      const b = images[second]!.get(key)
      if (!b) continue
      marks.push({
        ...place(a.position),
        firstCheck: a.index, secondCheck: b.index,
        shiftMm: Math.hypot(a.offset.eastMm - b.offset.eastMm, a.offset.northMm - b.offset.northMm),
      })
    }
    marks.sort((a, b) => b.shiftMm - a.shiftMm)
    const worst = marks[0]
    // Either photo's marks can show a shift since an earlier visit, shared or not.
    const pending = [first, second].flatMap(image => Array.from(images[image]!, ([key, { index, position, offset }]) =>
      ({ key: image + '/' + key, image, check: index, eastMm: offset.eastMm, northMm: offset.northMm, ...place(position) })))
    return { first, second, marks, pending: earlier.size ? pending : [], shared: marks.length, edges: 0, beyondReach: 0,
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
    if (pair.pending.length > 0) {
      let write = 0
      for (let idx = 0; idx < pair.pending.length; idx++) {
        const mark = pair.pending[idx]!
        if (reaches(mark, x, y, across)) atJoins.set(mark.key, mark)
        else pair.pending[write++] = mark
      }
      pair.pending.length = write
    }
    if (pair.marks.some(mark => reaches(mark, x, y, across))) return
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
  let compared = 0, overTolerance = 0
  let largest: { image: number, check: number, visitId: string, shiftMm: number } | null = null
  for (const [key, { image, check, eastMm, northMm }] of atJoins) {
    const before = earlier.get(key.slice(key.indexOf('/') + 1))
    if (!before) continue
    compared++
    let worst = 0
    for (const mark of before) {
      const shiftMm = Math.hypot(eastMm - mark.eastMm, northMm - mark.northMm)
      worst = Math.max(worst, shiftMm)
      if (!largest || shiftMm > largest.shiftMm) largest = { image, check, visitId: mark.visitId, shiftMm }
    }
    if (worst > toleranceMm) overTolerance++
  }
  // Null on the first visit. Zero compared means the shift at the joins is unknown, not zero.
  const sinceEarlierVisits = earlier.size ? { marksAtJoins: atJoins.size, compared, overTolerance, largest } : null
  return { visitId, radiusMm, toleranceMm, edges, beyondReach, sinceEarlierVisits, pairs: joins,
    pairsOverTolerance: joins.filter(row => row.exceedsTolerance).length, physicalAlignmentVerified: false }
}
