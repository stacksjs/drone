import type { HerdMark, HerdPhoto } from './herd-marks'
import { photoMarks } from './herd-marks'
import { int } from './patrol-input'

type Counts = ReturnType<typeof photoMarks>

// Retain a counterpart only for an isolated pair. Degrees, not all possible
// edges, keep the storage bounded even with 2,000 crowded marks on each side.
function links(points: HerdMark[]) {
  return points.map(() => ({ count: 0, index: -1 }))
}

function summarize(count: Counts, own: ReturnType<typeof links>, other: ReturnType<typeof links>) {
  const marks = count.marks.map(({ x, y }, index) => {
    const { count: neighbours, index: peer } = own[index]!
    const paired = neighbours === 1 && other[peer]!.count === 1
    return { x, y, neighbours, pairedIndex: paired ? peer : null,
      status: paired ? 'paired' : neighbours === 0 ? 'unpaired' : 'ambiguous' }
  })
  return {
    observerId: count.observerId, visibility: count.visibility, followUpSeconds: count.followUpSeconds,
    total: marks.length, unpaired: marks.filter(m => m.status === 'unpaired').length,
    ambiguous: marks.filter(m => m.status === 'ambiguous').length, marks,
  }
}

export function comparePhotoCounts(photo: HerdPhoto, left: unknown, right: unknown, tolerancePx: number) {
  const a = photoMarks(photo, left), b = photoMarks(photo, right)
  if (a.observerId === b.observerId) throw new TypeError('Two observer IDs required')
  int(tolerancePx, 0, Math.max(photo.width, photo.height))
  const first = links(a.marks), second = links(b.marks)
  const tolSq = tolerancePx * tolerancePx
  const sortedB = b.marks.map((mark, index) => ({ x: mark.x, y: mark.y, index })).sort((u, v) => u.x - v.x || u.index - v.index)
  for (let i = 0; i < a.marks.length; i++) {
    const p = a.marks[i]!
    const minX = p.x - tolerancePx, maxX = p.x + tolerancePx
    let lo = 0, hi = sortedB.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (sortedB[mid]!.x < minX) lo = mid + 1
      else hi = mid
    }
    for (let k = lo; k < sortedB.length; k++) {
      const q = sortedB[k]!
      if (q.x > maxX) break
      const dx = p.x - q.x, dy = p.y - q.y
      if (dx * dx + dy * dy > tolSq) continue
      const j = q.index
      first[i]!.count++
      first[i]!.index = j
      second[j]!.count++
      second[j]!.index = i
    }
  }
  const observerA = summarize(a, first, second), observerB = summarize(b, second, first)
  const paired = observerA.marks.filter(mark => mark.status === 'paired').length
  return {
    profile: 'herd-photo-comparison-v1', photoSha256: photo.photoSha256, width: photo.width, height: photo.height,
    tolerancePx, paired, observerA, observerB,
    partial: a.visibility === 'partial' || b.visibility === 'partial',
    unresolvedMarks: observerA.total + observerB.total - 2 * paired,
    independenceAuthenticated: false, physicalCountVerified: false,
  }
}
