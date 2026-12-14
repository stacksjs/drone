import { utmPoint } from '../mapping/utm'
import type { compareFence, fenceDecisions } from './fence'
import { scoutingWorksheet } from './scouting'

type Patrol = ReturnType<typeof compareFence>
type Segment = Patrol['report']['segments'][number]
type Position = ReturnType<typeof utmPoint>

// Interpolate in the survey grid, before geographic conversion. Keep adjacent
// endpoints identical and break date-line crossings per RFC 7946 section 3.1.9.
function line(crs: string, segment: Segment, start: number, end: number) {
  const { from, to, width, lengthMm } = segment
  const steps = Math.ceil(lengthMm * (end - start) / width / 25000)
  const parts: Position[][] = []
  let path: Position[] = []
  for (let i = 0; i <= steps; i++) {
    const fraction = (start + (end - start) * i / steps) / width
    const east = from.eastMm + (to.eastMm - from.eastMm) * fraction
    const north = from.northMm + (to.northMm - from.northMm) * fraction
    const next = utmPoint(crs, east / 1000, north / 1000)
    const last = path.at(-1)
    if (last && Math.abs(next[0] - last[0]) > 180) {
      const edge = last[0] > 0 ? 180 : -180
      const delta = next[0] + 2 * edge - last[0]
      if (last[0] === edge) {
        if (path.length > 1) parts.push(path)
        path = [[-edge, last[1]]]
      }
      else if (next[0] === -edge) next[0] = edge
      else {
        const latitude = last[1] + (next[1] - last[1]) * (edge - last[0]) / delta
        path.push([edge, latitude])
        parts.push(path)
        path = [[-edge, latitude]]
      }
    }
    path.push(next)
  }
  return [...parts, path]
}

function geometry(parts: Position[][]) {
  return parts.length === 1 ? { type: 'LineString', coordinates: parts[0] } : { type: 'MultiLineString', coordinates: parts }
}

export function fenceMaps({ report, survey }: Patrol, decisions: ReturnType<typeof fenceDecisions>) {
  const { crs, source, surveySha256, segments } = report
  const actions = new Map(decisions.map(row => [row.segment, row.decision]))
  // Never subdivide the blind route at changes in coverage or contrast.
  const blind = segments.map(segment => ({
    type: 'Feature', id: segment.segment, geometry: geometry(line(crs, segment, 0, segment.width)),
    properties: { sample: segment.segment, source, surveySha256, lengthMm: segment.lengthMm },
  }))
  // Group by state, retaining every disconnected run as separate geometry.
  // Serialize per segment to bound memory for heavily fragmented patrols.
  const groups = segments.flatMap(segment => {
    const byState = new Map<string, Segment['spans']>()
    for (const span of segment.spans) {
      const runs = byState.get(span.state)
      if (runs) runs.push(span)
      else byState.set(span.state, [span])
    }
    return Array.from(byState, ([state, runs]) => {
      const coverage = state === 'loss' ? 'flagged' : state === 'stable' ? 'clear' : 'unknown'
      const single = runs.length === 1 ? runs[0] : undefined
      const lengthMm = runs.reduce((sum, run) => sum + run.toMm - run.fromMm, 0)
      const parts = runs.flatMap(run => line(crs, segment, run.start, run.end))
      return JSON.stringify({
        type: 'Feature', geometry: geometry(parts),
        properties: {
          segment: segment.segment, source, coverage, state, lengthMm, runs: runs.length,
          fromMm: single?.fromMm ?? null, toMm: single?.toMm ?? null, segmentDecision: actions.get(segment.segment) ?? null,
        },
      })
    })
  })
  const header = JSON.stringify({ type: 'FeatureCollection', surveySha256, damageVerified: false })
  return [
    { path: 'intervals.geojson', contents: header.slice(0, -1) + ',"features":[' + groups.join(',') + ']}\n' },
    { path: 'blind/locations.geojson', contents: JSON.stringify({ type: 'FeatureCollection', features: blind }) + '\n' },
    { path: 'blind/checks.csv', contents: scoutingWorksheet(survey).csv },
  ]
}
