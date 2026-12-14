import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { analyzeHerd, herdDigest } from './herd'

type Report = ReturnType<typeof analyzeHerd>['report']
function inspectionMap(report: Report) {
  const { width, height, cellMm, groups } = report
  const scale = Math.min(640 / width, 440 / height)
  const left = 40 + (640 - width * scale) / 2, top = 136 + (440 - height * scale) / 2
  const text = (x: number, y: number, label: string, size = 16, color = '#173d3a') =>
    `<text x="${x}" y="${y}" font-size="${size}" fill="${color}">${label}</text>`
  const palette = ['#bbc2c2', '#dceade', '#b23b21', '#db9c27']
  const paths = palette.map(() => '')
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width;) {
      const state = report.grid[y * width + x]!
      let end = x + 1
      while (end < width && report.grid[y * width + end] === state) end++
      paths[Math.min(3, state)] += `M${x} ${y}h${end - x}v1h-${end - x}z`
      x = end
    }
  }
  const parts = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1020" height="660" viewBox="0 0 1020 660" font-family="system-ui,sans-serif">',
    '<title>Thermal pasture inspection, north up</title><rect width="1020" height="660" fill="#faf9f4"/>',
    text(40, 38, report.source.toUpperCase() + '   /   ' + new Date(report.asOfMs).toISOString(), 13),
    text(40, 79, 'Pasture heat signatures', 32),
    text(40, 111, 'North up   /   ' + width * cellMm / 1000 + ' m by ' + height * cellMm / 1000 + ' m   /   ' + cellMm / 1000 + ' m cells'),
    `<g transform="translate(${left} ${top}) scale(${scale})" shape-rendering="crispEdges">`,
    ...paths.map((d, i) => d ? `<path d="${d}" fill="${palette[i]}"/>` : ''),
    '</g>',
  ]
  for (const group of groups) {
    const { left: x, top: y, right, bottom } = group.bounds
    const color = group.reason ? '#925600' : '#184f51'
    if (group.reason || group.isolationReview) parts.push(`<rect x="${left + x * scale - 3}" y="${top + y * scale - 3}" width="${(right - x) * scale + 6}" height="${(bottom - y) * scale + 6}" fill="none" stroke="${color}" stroke-width="2" stroke-dasharray="${group.reason ? '5 3' : 'none'}"/>`)
    if (scale >= 14 && groups.length <= 24) parts.push(text(left + x * scale, top + y * scale - 7, '#' + group.label, 13, color))
  }
  parts.push(text(720, 150, report.status.toUpperCase(), 14), text(720, 194, report.candidateCount + ' candidates', 26),
    text(720, 226, report.unresolvedGroups + ' unresolved groups'),
    text(720, 255, report.isolationReviews + ' isolation checks'),
    text(720, 284, report.overlapCells + ' overlapping cells'),
    text(720, 313, report.unseenCells + report.uncertainCells + ' cells unknown'),
    text(720, 366, report.differenceFromExpected === null ? 'Comparison withheld' : 'Expected head count ' + report.expectedHead, 18),
    text(720, 408, 'Review key', 18),
    text(720, 441, 'Solid box   /   Check isolation', 15),
    text(720, 469, 'Dashed box   /   Unresolved', 15, '#925600'),
    text(720, 506, 'Red   /   Warm', 15, '#9d3924'),
    text(720, 532, 'Grey   /   No usable view', 15),
    text(720, 558, 'Amber   /   Conflicting or uncertain', 15, '#925600'),
    text(40, 625, 'Check the block on foot. Heat signatures alone cannot establish animal identity, absence or health.', 16), '</svg>')
  return parts.join('\n') + '\n'
}

export async function writeHerdReview(directory: string, block: string, patrol: string, asOfMs: number) {
  const { summary, report } = analyzeHerd(block, patrol, asOfMs)
  const entries = [
    { path: 'block.json', contents: block }, { path: 'patrol.json', contents: patrol },
    { path: 'report.json', contents: JSON.stringify(report) + '\n' }, { path: 'inspection.svg', contents: inspectionMap(report) },
  ]
  const files = entries.map(entry => ({ path: entry.path, sha256: herdDigest(entry.contents), bytes: Buffer.byteLength(entry.contents) }))
  const manifest = JSON.stringify({ profile: report.profile, files }) + '\n'
  await writeCompletedArtifact(directory, entries, manifest)
  return { kind: 'thermal-herd-screen', source: report.source, ...summary, manifestSha256: herdDigest(manifest) }
}
