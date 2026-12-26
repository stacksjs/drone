import { escapeXml, formatUtcIso } from '../shared/browser-files'
import type { analyzeHerd } from './herd'
import { type compareHerdReference, herdMapMatches } from './herd-reference'
import type { prepareHerdView } from './herd-view'

type Report = ReturnType<typeof analyzeHerd>['report']
type Overlay = NonNullable<Awaited<ReturnType<typeof prepareHerdView>>['overlay']>
type Comparison = ReturnType<typeof compareHerdReference>

export function herdGridPaths(report: Report) {
  const { width, height, grid } = report
  const buckets: [string[], string[], string[], string[]] = [[], [], [], []]
  for (let y = 0; y < height; y++) {
    const base = y * width
    for (let x = 0; x < width;) {
      const bucket = Math.min(3, grid[base + x]!)
      let end = x + 1
      while (end < width && Math.min(3, grid[base + end]!) === bucket) end++
      buckets[bucket]!.push(`M${x} ${y}h${end - x}v1h-${end - x}z`)
      x = end
    }
  }
  return buckets.map(parts => parts.join(''))
}

/** Private, self-contained operator copy. Only the exact validated photo and bounded numeric geometry enter the image. */
export function herdOverlay(report: Report, view: Overlay, comparison: Comparison) {
  const { width, height, cellMm, westMm, northMm } = report
  const scale = Math.min(880 / width, 550 / height)
  const w = scale * width, h = scale * height, x = (960 - w) / 2, y = 140 + (550 - h) / 2
  const text = (left: number, top: number, value: string, size = 18, color = '#243e42') =>
    `<text x="${left}" y="${top}" font-size="${size}" fill="${color}">${escapeXml(value)}</text>`
  const paths = herdGridPaths(report)
  const { scores } = comparison
  const matches = herdMapMatches(comparison)
  const byLabel = new Map(Array.from(matches.values(), pair => [pair.label, pair] as const))
  const separation = (pair?: { minDistanceMm: number, maxDistanceMm: number }) =>
    pair ? ' / ' + pair.minDistanceMm + ' to ' + pair.maxDistanceMm + ' mm' : ''
  const count = (n: number, unit: string) => n + ' ' + unit + (n === 1 ? '' : 's')
  const summary = scores ? scores.matched + ' matched   /   ' + count(scores.missed, 'mark') + ' only   /   ' + scores.falsePositives + ' heat only'
    : 'Scores withheld   /   ' + comparison.status.replaceAll('-', ' ')
  const parts = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="874" viewBox="0 0 960 874" font-family="system-ui,sans-serif">',
    '<title>Thermal groups and independent marks on a registered pasture photograph</title>',
    '<rect width="960" height="874" fill="#faf9f4"/>',
    text(40, 37, report.source.toUpperCase() + '   /   PASTURE REVIEW   /   ' + formatUtcIso(report.asOfMs), 15),
    text(40, 82, summary, 31),
    text(40, 116, count(report.candidateCount, 'candidate') + '   /   ' + count(report.unresolvedGroups, 'unresolved group') + '   /   ' + count(view.marks.length, 'mark') + '   /   North up'),
    `<image x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="none" href="data:image/png;base64,${view.photo.toString('base64')}"/>`,
    `<g transform="translate(${x} ${y}) scale(${scale})" shape-rendering="crispEdges">`,
    paths[0] ? `<path data-mask="unseen" d="${paths[0]}" fill="#475569" fill-opacity=".88"/>` : '',
    paths[3] ? `<path data-mask="uncertain" d="${paths[3]}" fill="#f59e0b" fill-opacity=".76"/>` : '',
    '</g>',
  ]
  const radius = Math.min(17, Math.max(6, scale * 0.6))
  for (const group of report.groups) {
    const cx = x + (group.eastMm - westMm) * scale / cellMm
    const cy = y + (northMm - group.northMm) * scale / cellMm
    const pair = byLabel.get(group.label)
    const result = !scores ? 'unscored' : pair ? 'matched' : 'false-positive'
    const color = result === 'matched' ? '#6fffe0' : result === 'false-positive' ? '#ff6374' : '#ffffff'
    const ring = `cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke-dasharray="${scores ? 'none' : '5 4'}"`
    parts.push(`<g data-thermal="${group.label}" data-result="${result}"><title>Thermal group ${group.label} / ${escapeXml(group.reason ?? result)}${escapeXml(separation(pair))}</title>`,
      `<circle ${ring} stroke="#102324" stroke-width="6"/><circle ${ring} stroke="${color}" stroke-width="3"/></g>`)
  }
  for (const [i, mark] of view.marks.entries()) {
    const cx = x + (mark.x + 0.5) * w / view.width, cy = y + (mark.y + 0.5) * h / view.height
    const id = 'mark-' + (i + 1)
    const pair = matches.get(id)
    const result = !scores ? 'unscored' : pair ? 'matched' : 'missed'
    const cross = `M${cx - 7} ${cy}h14M${cx} ${cy - 7}v14`
    parts.push(`<g data-mark="${id}" data-result="${result}"><title>${escapeXml(id)} / ${escapeXml(result)}${escapeXml(separation(pair))}</title>`,
      `<path d="${cross}" stroke="#102324" stroke-width="6"/><path d="${cross}" stroke="${result === 'missed' ? '#ffe566' : '#ffffff'}" stroke-width="3"/></g>`)
  }
  parts.push(text(40, 728, scores ? 'Teal ring with cross   /   Match' : 'Dashed ring   /   Thermal group'),
    text(380, 728, scores ? 'Pink ring   /   Heat only' : 'White cross   /   Observer mark'),
    scores ? text(657, 728, 'Yellow cross   /   Mark only') : '',
    text(40, 763, count(report.unseenCells, 'unseen cell') + ' in grey   /   ' + count(report.uncertainCells, 'uncertain cell') + ' in amber   /   ' + cellMm / 1000 + ' m cells'),
    text(40, 803, 'Rings show heat centroids. Check the original images and inspection cells before a field visit.', 17),
    text(40, 835, 'Markers may overlap. Counts cannot establish animal identity, absence or health.', 17),
    text(40, 862, 'Bound ' + comparison.boundMm + ' mm   /   Tolerance ' + comparison.toleranceMm + ' mm   /   Centroid to observer mark', 16),
    '</svg>')
  return parts.join('\n') + '\n'
}
