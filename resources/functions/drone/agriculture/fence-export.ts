import { createImageData, encode } from 'ts-images'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { escapeXml, formatUtcIso } from '../shared/browser-files'
import { compareFence, fenceDecisions, fenceDigest } from './fence'
import { fenceMaps } from './fence-map'
import { extractFencePhotos } from './fence-photos'

type Inspection = ReturnType<typeof compareFence>
type Decisions = ReturnType<typeof fenceDecisions>
const metres = (mm: number) => Number((mm / 1000).toFixed(3)) + ' m'

async function sheet({ report, reference, current }: Inspection, decisions: Decisions) {
  const text = (x: number, y: number, label: string, size = 15, color = '#213b38') =>
    `<text x="${x}" y="${y}" font-size="${size}" fill="${color}">${escapeXml(label)}</text>`
  const height = 218 + report.segments.length * 128
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="1060" height="${height}" viewBox="0 0 1060 ${height}" font-family="system-ui,sans-serif">`,
    '<title>Fence patrol comparison for ground review</title><rect width="100%" height="100%" fill="#f7f7f1"/>',
    text(40, 38, (report.source === 'synthetic' ? 'SYNTHETIC PATROL' : 'UNVERIFIED PATROL') + '    /    ' + formatUtcIso(report.asOfMs), 13),
    text(40, 82, 'Fence inspection', 34),
    text(40, 118, metres(report.lengthMm) + ' planned route', 17),
    text(296, 118, metres(report.flaggedMm) + ' contrast loss', 17, '#a73721'),
    text(563, 118, metres(report.unknownMm) + ' unknown', 17, '#885800'),
    text(810, 118, metres(report.lengthMm - report.flaggedMm - report.unknownMm) + ' no loss detected', 17, '#146a64'),
    text(40, 165, 'SECTION', 13), text(230, 165, 'REFERENCE', 13), text(640, 165, 'CURRENT', 13),
  ]
  for (const [i, s] of report.segments.entries()) {
    const y = 183 + i * 128
    const action = decisions.find(d => d.segment === s.segment)?.decision
    const label = s.segment.length <= 18 ? s.segment : 'Section ' + (i + 1)
    parts.push(text(40, y + 18, label), text(40, y + 44, metres(s.lengthMm) + ' / ' + s.prediction, 14))
    if (action) parts.push(text(40, y + 70, action.toUpperCase(), 13))
    for (const [j, visit] of [reference, current].entries()) {
      const x = 230 + j * 410, view = visit.views.get(s.segment)
      if (!view) {
        parts.push(`<rect x="${x}" y="${y}" width="380" height="54" fill="#e8e9e4"/>`, text(x + 12, y + 33, 'No capture'))
        continue
      }
      const image = createImageData(s.width, 9, { hasAlpha: true, bitDepth: 8 })
      const data = image.data
      for (let index = 0; index < s.width * 9; index++) {
        const value = view.bytes[index]!
        const offset = index * 4
        data[offset] = value
        data[offset + 1] = value
        data[offset + 2] = value
        data[offset + 3] = 255
      }
      const encoded = await encode(image, 'png')
      const png = Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength).toString('base64')
      parts.push(`<image x="${x}" y="${y}" width="380" height="54" preserveAspectRatio="none" href="data:image/png;base64,${png}"/>`)
      parts.push(text(x, y + 91, formatUtcIso(view.capturedAtMs), 12))
    }
    for (const span of s.spans) {
      const color = span.state === 'stable' ? '#146a64' : span.state === 'loss' ? '#bc3f23' : '#d79a17'
      parts.push(`<rect x="${640 + 380 * span.start / s.width}" y="${y + 58}" width="${380 * (span.end - span.start) / s.width}" height="9" fill="${color}"/>`)
    }
    const loss = s.spans.find(span => span.state === 'loss')
    const note = loss ? metres(loss.fromMm) + ' to ' + metres(loss.toMm) : s.spans.find(span => span.state !== 'stable')?.state
    if (note) parts.push(text(40, y + 92, note, 13))
  }
  return parts.join('\n') + '\n</svg>\n'
}

export async function writeFenceReview(directory: string, route: string, prior: string, today: string, asOfMs: number, review?: string) {
  return publishFence(directory, route, prior, today, asOfMs, review)
}

export async function writeFencePhotos(directory: string, route: string, campaign: string, asOfMs: number, review?: string) {
  const photos = await extractFencePhotos(route, campaign)
  const result = await publishFence(directory, route, photos.prior, photos.today, asOfMs, review, photos)
  return { ...result, extraction: photos.summary }
}

async function publishFence(directory: string, route: string, prior: string, today: string, asOfMs: number, review?: string,
  photos?: Awaited<ReturnType<typeof extractFencePhotos>>) {
  const inspection = compareFence(route, prior, today, asOfMs)
  const { report, summary, survey } = inspection
  const decisions = fenceDecisions(review, report)
  const entries = [
    ...photos?.entries ?? [],
    ...fenceMaps(inspection, decisions),
    { path: 'route.json', contents: route }, { path: 'reference.json', contents: prior }, { path: 'current.json', contents: today },
    { path: 'survey.csv', contents: survey }, { path: 'inspection.svg', contents: await sheet(inspection, decisions) },
    { path: 'report.json', contents: JSON.stringify({ ...report, decisions, reviewerAuthenticated: false }) + '\n' },
  ]
  if (review !== undefined) entries.push({ path: 'review.json', contents: review })
  const files = entries.map(entry => ({ path: entry.path, sha256: fenceDigest(entry.contents), bytes: Buffer.byteLength(entry.contents) }))
  const manifest = JSON.stringify({ profile: report.profile, files }) + '\n'
  await writeCompletedArtifact(directory, entries, manifest, { owned: true })
  return { kind: 'fence-inspection', source: report.source, ...summary, decisions: decisions.length, damageVerified: false, manifestSha256: fenceDigest(manifest) }
}
