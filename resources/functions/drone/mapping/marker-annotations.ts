import { pestHash } from '../agriculture/pests'
import { readMarkerLabels, type MarkerPoint as Point } from './marker-labels'

type Scan = { imageSha256: string, status: 'review' | 'overloaded', readings: Point[] }

export function markerAnnotations(text: string, plan: { manifestSha256: string }[]) {
  const rows = readMarkerLabels(text)
  const byCapture = new Map(rows.map(row => [row.manifestSha256, row]))
  const frames = plan.map(({ manifestSha256 }) => {
    const row = byCapture.get(manifestSha256)
    if (!row) throw new TypeError('Missing marker annotations')
    byCapture.delete(manifestSha256)
    return row
  })
  if (byCapture.size) throw new TypeError('Unexpected marker annotations')
  return { sourceSha256: pestHash(text), frames }
}

export function scoreMarkers(reference: { imageSha256: string, marks: Point[] | null }, scan: Scan) {
  if (reference.imageSha256 !== scan.imageSha256) throw new TypeError('Wrong marker image')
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
