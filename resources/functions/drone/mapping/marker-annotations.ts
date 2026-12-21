import { int, record } from '../agriculture/patrol-input'
import { pestHash } from '../agriculture/pests'
import { fullStill } from '../payloads/types'

type Point = { code: number, x: number, y: number }
type Scan = { imageSha256: string, status: 'review' | 'overloaded', readings: Point[] }

function check(ok: unknown): asserts ok {
  if (!ok) throw new TypeError('Invalid marker annotations')
}

function coordinate(value: unknown, size: number) {
  check(typeof value === 'number' && value >= .5 && value <= size - .5)
  return value
}

export function markerAnnotations(text: string, plan: { manifestSha256: string }[]) {
  const file = record(JSON.parse(text), 'profile frames')
  check(file.profile === 'field-6-annotations-v1' && Array.isArray(file.frames) && file.frames.length === plan.length)
  const images = new Set<string>()
  const frames = file.frames.map((entry, index) => {
    const { manifestSha256, imageSha256, marks } = record(entry, 'manifestSha256 imageSha256 marks')
    check(manifestSha256 === plan[index]!.manifestSha256 && typeof imageSha256 === 'string'
      && /^[a-f0-9]{64}$/.test(imageSha256) && !images.has(imageSha256))
    images.add(imageSha256)
    if (marks === null) return { imageSha256, marks }
    check(Array.isArray(marks) && marks.length <= 132)
    const points: Point[] = []
    for (const item of marks) {
      const mark = record(item, 'code x y')
      const code = int(mark.code, 0, 607)
      const x = coordinate(mark.x, fullStill.width), y = coordinate(mark.y, fullStill.height)
      // Reference discs must not overlap, including at the boundary.
      check(!points.some(p => p.code === code || Math.hypot(x - p.x, y - p.y) <= 2))
      points.push({ code, x, y })
    }
    return { imageSha256, marks: points }
  })
  return { sourceSha256: pestHash(text), frames }
}

export function scoreMarkers(reference: ReturnType<typeof markerAnnotations>['frames'][number], scan: Scan) {
  check(reference.imageSha256 === scan.imageSha256)
  const { marks } = reference
  if (!marks || scan.status === 'overloaded') return { scored: false as const, uncertain: !marks, overloaded: scan.status === 'overloaded' }
  const missed: number[] = [], misplaced: number[] = [], wrongAtCentre: number[] = []
  let matches = 0, maxErrorPx: number | null = null
  for (const point of marks) {
    const distance = (p: Point) => Math.hypot(p.x - point.x, p.y - point.y)
    const nearby = scan.readings.filter(p => distance(p) <= 1)
    if (nearby.some(p => p.code !== point.code)) wrongAtCentre.push(point.code)
    const same = scan.readings.filter(p => p.code === point.code)
    if (same.length === 1) {
      const error = distance(same[0]!)
      maxErrorPx = Math.max(maxErrorPx ?? 0, error)
      if (error > 1) misplaced.push(point.code)
      else if (nearby.length === 1) {
        matches++
        continue
      }
    }
    missed.push(point.code)
  }
  return { scored: true as const, matches, missed, misplaced, wrongAtCentre, maxErrorPx, unmatchedReadings: scan.readings.length - matches }
}

export function summarizeMarkers(sourceSha256: string, scores: ReturnType<typeof scoreMarkers>[]) {
  let scoredFrames = 0, uncertainFrames = 0, overloadedFrames = 0, matches = 0, missed = 0, unmatchedReadings = 0
  let maxErrorPx: number | null = null
  for (const score of scores) {
    if (!score.scored) {
      if (score.uncertain) uncertainFrames++
      if (score.overloaded) overloadedFrames++
      continue
    }
    scoredFrames++
    matches += score.matches
    missed += score.missed.length
    unmatchedReadings += score.unmatchedReadings
    if (score.maxErrorPx !== null) maxErrorPx = Math.max(maxErrorPx ?? 0, score.maxErrorPx)
  }
  return { sourceSha256, independenceVerified: false, tolerancePx: 1, scoredFrames, uncertainFrames, overloadedFrames,
    matches, missed, unmatchedReadings, maxErrorPx,
    precision: matches + unmatchedReadings ? matches / (matches + unmatchedReadings) : null,
    recall: matches + missed ? matches / (matches + missed) : null }
}
