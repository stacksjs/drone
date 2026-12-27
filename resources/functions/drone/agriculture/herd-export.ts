import { herdGridPaths, herdOverlay } from './herd-overlay'
import { prepareHerdView } from './herd-view'
import type { HerdReferencePoint } from './herd-reference'
import { compareHerdReferenceWithPoints, herdMapMatches } from './herd-reference'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { registeredGeoTiff } from '../mapping/geotiff'
import { utmPoint } from '../mapping/utm'
import { escapeXml, formatUtcIso } from '../shared/browser-files'
import { analyzeHerd, herdDigest } from './herd'
import { herdHistory } from './herd-history'

type Report = ReturnType<typeof analyzeHerd>['report']
function inspectionMap(report: Report) {
  const { width, height, cellMm, groups } = report
  const scale = Math.min(640 / width, 440 / height)
  const left = 40 + (640 - width * scale) / 2, top = 136 + (440 - height * scale) / 2
  const text = (x: number, y: number, label: string, size = 16, color = '#173d3a') =>
    `<text x="${x}" y="${y}" font-size="${size}" fill="${color}">${escapeXml(label)}</text>`
  const palette = ['#bbc2c2', '#dceade', '#b23b21', '#db9c27']
  const paths = herdGridPaths(report)
  const parts = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1020" height="660" viewBox="0 0 1020 660" font-family="system-ui,sans-serif">',
    '<title>Thermal pasture inspection, north up</title><rect width="1020" height="660" fill="#faf9f4"/>',
    text(40, 38, report.source.toUpperCase() + '   /   ' + formatUtcIso(report.asOfMs), 13),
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

function locations(report: Report, history?: ReturnType<typeof herdHistory>) {
  const { width, cellMm, westMm, northMm, crs, source, visitSha256 } = report
  const latest = history?.transitions.at(-1)
  const frames = new Map(report.captures.map(frame => [frame.captureId, frame]))
  const features = report.groups.map((group, index) => {
    const { inspectionCell, label, reason, isolationReview, captureIds } = group
    const eastM = (westMm + (inspectionCell % width + 0.5) * cellMm) / 1000
    const northM = (northMm - (Math.floor(inspectionCell / width) + 0.5) * cellMm) / 1000
    const match = latest?.observations[index]
    const earliestMs = Math.min(...captureIds.map(id => frames.get(id)!.earliest))
    const latestMs = Math.max(...captureIds.map(id => frames.get(id)!.latest))
    return {
      type: 'Feature', id: label, geometry: { type: 'Point', coordinates: utmPoint(crs, eastM, northM) },
      properties: {
        label, source, visitSha256, captureIds, earliestMs, latestMs, asOfMs: report.asOfMs,
        inspectionCell, eastM, northM, utmCrs: crs, reason,
        status: reason ? 'unresolved' : 'candidate', isolationReview, trackId: match?.trackId ?? null,
        association: match?.association ?? null, persistentIsolationReview: match?.persistentIsolationReview ?? null,
        identityAuthenticated: false,
      },
    }
  })
  return JSON.stringify({ type: 'FeatureCollection', features }) + '\n'
}

function coverage(report: Report) {
  const colors = [[187, 194, 194, 255], [220, 234, 222, 255], [178, 59, 33, 255], [219, 156, 39, 255]]
  const pixels = Buffer.alloc(report.grid.length * 4)
  for (const [index, value] of report.grid.entries()) pixels.set(colors[Math.min(3, value)]!, index * 4)
  return registeredGeoTiff({ ...report, samplesPerSide: 1 }, pixels)
}

function referenceMap(report: Report, points: readonly HerdReferencePoint[], comparison: ReturnType<typeof compareHerdReferenceWithPoints>['comparison']) {
  const matches = herdMapMatches(comparison)
  const features = points.map(({ pointId, eastMm, northMm }) => {
    const pair = matches.get(pointId)
    return {
      type: 'Feature', id: pointId, geometry: { type: 'Point', coordinates: utmPoint(report.crs, eastMm / 1000, northMm / 1000) },
      properties: {
        pointId, source: report.source, visitSha256: report.visitSha256, referenceSha256: comparison.referenceSha256,
        comparisonStatus: comparison.status, status: !comparison.scores ? 'unscored' : pair ? 'matched' : 'missed',
        toleranceMm: comparison.toleranceMm, boundMm: comparison.boundMm, label: pair?.label ?? null,
        distanceMm: pair?.distanceMm ?? null, minDistanceMm: pair?.minDistanceMm ?? null, maxDistanceMm: pair?.maxDistanceMm ?? null,
      },
    }
  })
  return JSON.stringify({ type: 'FeatureCollection', features }) + '\n'
}

export async function writeHerdReview(directory: string, block: string, patrol: string, asOfMs: number, earlier?: string, input?: string, viewPath?: string) {
  const { summary, report } = analyzeHerd(block, patrol, asOfMs)
  const history = earlier === undefined ? undefined : herdHistory(block, report, earlier)
  if (history && !history.complete) {
    summary.status = 'partial'
    summary.differenceFromExpected = null
  }
  const view = viewPath === undefined ? undefined : await prepareHerdView(report, viewPath, input)
  const reference = view ? view.reference : input
  const compared = reference === undefined ? undefined : compareHerdReferenceWithPoints(report, reference)
  const comparison = compared?.comparison
  const assessment = { ...report, ...summary, history, comparison }
  const entries = [
    ...(view?.entries ?? []),
    ...(view?.overlay && comparison ? [{ path: 'comparison.svg', contents: herdOverlay(report, view.overlay, comparison) }] : []),
    { path: 'block.json', contents: block }, { path: 'patrol.json', contents: patrol },
    { path: 'report.json', contents: JSON.stringify(assessment) + '\n' }, { path: 'inspection.svg', contents: inspectionMap(assessment) },
    { path: 'locations.geojson', contents: locations(report, history) },
    { path: 'coverage.tif', contents: coverage(report) },
    ...(reference === undefined || !compared || !comparison ? [] : [
      { path: 'reference.json', contents: reference },
      { path: 'reference.geojson', contents: referenceMap(report, compared.points, comparison) },
    ]),
    ...(earlier === undefined ? [] : [{ path: 'history.json', contents: earlier }]),
  ]
  const files = entries.map(entry => ({ path: entry.path, sha256: herdDigest(entry.contents), bytes: typeof entry.contents === 'string' ? Buffer.byteLength(entry.contents) : entry.contents.length }))
  const manifest = JSON.stringify({ profile: report.profile, files }) + '\n'
  await writeCompletedArtifact(directory, entries, manifest, { directories: view ? ['blind'] : [], owned: true })
  return {
    kind: 'thermal-herd-screen', source: report.source, ...summary, manifestSha256: herdDigest(manifest),
    ...(comparison ? { comparison: { status: comparison.status, scores: comparison.scores, referenceSha256: comparison.referenceSha256 } } : {}),
    continued: history?.continued ?? null, persistentIsolationReviews: history?.persistentIsolationReviews ?? null,
  }
}
