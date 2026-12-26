import type { ScoutStage } from './scout-diagnostics'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { verifyRgbCampaign } from '../mapping/registered-rgb'
import { utmPoint } from '../mapping/utm'
import { escapeXml } from '../shared/browser-files'
import { analyzePests, pestHash, pestReviews } from './pests'
import { scoutingWorksheet } from './scouting'

type Report = ReturnType<typeof analyzePests>['report']

// Enumerate the entire frozen grid independently of the prediction layer.
function blindLocations(plan: Report['plan'], surveySha256: string) {
  const { width, height, cellMm, westMm, northMm, crs, source } = plan
  const features = Array.from({ length: width * height }, (_, cell) => {
    const eastM = (westMm + (cell % width + 0.5) * cellMm) / 1000
    const northM = (northMm - (Math.floor(cell / width) + 0.5) * cellMm) / 1000
    const sample = 'cell-' + cell
    return {
      type: 'Feature', id: sample,
      geometry: { type: 'Point', coordinates: utmPoint(crs, eastM, northM) },
      properties: { sample, source, surveySha256, cellSizeM: cellMm / 1000, utmCrs: crs, eastM, northM },
    }
  })
  return JSON.stringify({ type: 'FeatureCollection', features }) + '\n'
}

/**
 * A bare history holds one vote per cell and no pixels, so nothing can tell whether its sampling
 * could have stepped over a narrow loss. Only a replay of the registered images checks that.
 */
export const uncheckedSampling = 'not-checked-without-images'

function map(report: Report, samplingChecked: boolean) {
  const { width, height, cellMm } = report.plan
  const text = (x: number, y: number, label: string, size = 16, color = '#153f39') =>
    `<text x="${x}" y="${y}" font-size="${size}" fill="${color}">${escapeXml(label)}</text>`
  const parts = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1060" height="588" viewBox="0 0 1060 588" font-family="system-ui,sans-serif">',
    '<title>Green cover loss for ground inspection</title><rect width="1060" height="588" fill="#faf9f3"/>',
    text(40, 40, report.source.toUpperCase() + '   /   ' + (report.stale ? 'STALE VISIT' : report.status.toUpperCase()), 14),
    text(40, 84, 'Green cover loss between surveys', 33),
    text(40, 118, 'North up   /   ' + cellMm / 1000 + ' m cells   /   Both views compared with the same baseline'),
  ]
  if (!samplingChecked) parts.push(text(40, 140, 'No survey images supplied. Narrow losses between samples were not checked for.', 14, '#9d3924'))
  const scale = Math.min(470 / width, 305 / height)
  const active = new Set(report.alerts.map(e => e.trackId))
  const views = report.timeline.slice(-2)
  for (const [index, view] of views.entries()) {
    const x = 40 + index * 510, left = x + (470 - width * scale) / 2, top = 182 + (305 - height * scale) / 2
    parts.push(text(x, 161, 'Visit ' + view.sequence + '   /   ' + new Date(view.capturedAtMs).toISOString().split('T')[0]!, 18))
    const area = view.patches.reduce((total, patch) => total + patch.areaM2, 0)
    if (view.alignment?.passed === false) parts.push(text(x + 258, 161, 'Check landmark alignment', 15, '#9d3924'))
    else parts.push(text(x + 331, 161, Number(area.toFixed(4)) + ' m² flagged', 15, '#9d3924'))
    if (view.belowRelativeThreshold) parts.push(text(x, 505, 'Check grey cells for loss below the relative threshold (' + view.belowRelativeThreshold.length + ')', 14, '#9d3924'))
    parts.push(`<g transform="translate(${left} ${top}) scale(${scale})">`)
    // Run-length encode contiguous same-state cells per row into 3 compact paths.
    const runs: Record<string, string[]> = { '#dae9d9': [], '#bf4825': [], '#b6bfc2': [] }
    for (let row = 0; row < height; row++) {
      const base = row * width
      let col = 0
      while (col < width) {
        const v = view.grid[base + col]!
        let end = col + 1
        while (end < width && view.grid[base + end] === v) end++
        const fill = v === -1 ? '#b6bfc2' : v ? '#bf4825' : '#dae9d9'
        runs[fill]!.push(`M${col} ${row}h${end - col}v1h-${end - col}z`)
        col = end
      }
    }
    const strokeWidth = Math.min(0.04, 1 / scale)
    for (const [fill, segments] of Object.entries(runs)) {
      if (segments.length) parts.push(`<path d="${segments.join('')}" fill="${fill}" stroke="#faf9f3" stroke-width="${strokeWidth}"/>`)
    }
    for (const p of view.patches) {
      const i = p.inspection.cell
      if (view === views.at(-1) && active.has(p.trackId)) parts.push(`<circle cx="${i % width + 0.5}" cy="${Math.floor(i / width) + 0.5}" r="0.43" fill="none" stroke="#ffdc56" stroke-width="0.09"/>`)
      parts.push(`<circle cx="${i % width + 0.5}" cy="${Math.floor(i / width) + 0.5}" r="0.28" fill="none" stroke="white" stroke-width="0.07"/>`)
    }
    parts.push('</g>')
  }
  parts.push(text(40, 526, 'Red / Less green cover'), text(260, 526, 'White ring / Inspection point'),
    text(550, 526, 'Gold ring / Area alert'), text(810, 526, 'Grey / Unknown'),
    text(40, 559, 'Check crops and weeds separately on foot. Green cover changes alone cannot identify insects or justify treatment.', 15), '</svg>')
  return parts.join('\n') + '\n'
}

export async function writePestReview(directory: string, route: string, history: string, asOfMs: number, review?: string) {
  return publishReview(directory, route, history, asOfMs, review)
}

type ScoutProgress = (stage: Extract<ScoutStage, 'map-replay' | 'assessment' | 'publication'>) => void

export async function scoutRegisteredMaps(maps: string, digest: string, asOfMs: number, directory: string, review?: string, progress?: ScoutProgress) {
  progress?.('map-replay')
  const replay = await verifyRgbCampaign(maps, digest)
  const { receipt, routeText, history } = replay
  progress?.('assessment')
  const result = await publishReview(directory, routeText, history, asOfMs, review, replay, progress)
  return { ...result, registration: receipt }
}

async function publishReview(directory: string, route: string, history: string, asOfMs: number, review?: string,
  replay?: Awaited<ReturnType<typeof verifyRgbCampaign>>, progress?: ScoutProgress) {
  const registration = replay?.receipt
  const { report, summary, survey } = analyzePests(route, history, asOfMs, replay)
  const reviews = pestReviews(report, review)
  // Registered reports carry their own per-visit sampling result, so only a bare history is labelled.
  const sampling = replay ? {} : { samplingSupport: uncheckedSampling }
  const handled = new Set(reviews.map(r => r.alertId))
  const pending = report.alerts.filter(e => !handled.has(e.alertId))
  const entries = [
    { path: 'route.json', contents: route }, { path: 'history.json', contents: history },
    { path: 'report.json', contents: JSON.stringify({ ...report, ...sampling, reviews, pending, reviewerAuthenticated: false }) + '\n' },
    { path: 'survey.csv', contents: survey }, { path: 'inspection.svg', contents: map(report, replay !== undefined) },
  ]
  if (review !== undefined) entries.push({ path: 'review.json', contents: review })
  if (registration) {
    entries.push(
      { path: 'registration.json', contents: JSON.stringify(registration) + '\n' },
      { path: 'blind/checks.csv', contents: scoutingWorksheet(survey).csv },
      { path: 'blind/locations.geojson', contents: blindLocations(report.plan, summary.surveySha256) },
    )
  }
  const files = entries.map(entry => ({ path: entry.path, sha256: pestHash(entry.contents), bytes: Buffer.byteLength(entry.contents) }))
  const manifest = JSON.stringify({ profile: report.plan.profile, files }) + '\n'
  progress?.('publication')
  await writeCompletedArtifact(directory, entries, manifest)
  return { kind: 'canopy-loss-review', ...summary, ...sampling, pending: pending.length, manifestSha256: pestHash(manifest) }
}
