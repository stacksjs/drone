import { splitGaps } from './fence-gaps'
import { minimumLossColumns } from './fence-sampling'
import type { GroundWalk } from './ground-client'
import { invalid, label } from './scouting-input'

const states = ['stable', 'loss', 'short-loss', 'masked', 'missing-current', 'missing-reference', 'invalid-time',
  'stale-reference', 'stale-current', 'weak-reference', 'calibration', 'alignment', 'flat-image', 'uncertain'] as const

// Reconcile the operator's interval report with the blind route and original survey.
// The returned ground finding describes a whole segment and cannot resolve a coverage gap.
export function fenceCoverage(text: string, walk: GroundWalk, observations: Map<string, string>) {
  const report = JSON.parse(text)
  if (report.profile !== 'rail-contrast-v1' || report.surveySha256 !== walk.surveySha256
    || report.source !== walk.sites[0]!.source || report.damageVerified !== false
    || !Array.isArray(report.segments) || report.segments.length !== walk.sites.length || report.segments.length > 256) invalid()
  const { minSpanMm } = report
  if (!Number.isSafeInteger(minSpanMm) || minSpanMm < 1) invalid()
  const sites = new Map(walk.sites.map(site => [site.sample, site]))
  const sections = new Map<string, {
    measurements: ReturnType<typeof splitGaps>, pitchMm: number, minSpanMm: number, requiredColumns: number,
    flaggedM: number, unknownM: number, intervals: string[],
  }>()
  const measured = { gaps: 0, measuredMm: 0, lossMm: 0, stableMm: 0, unknownMm: 0 }
  let total = 0, flagged = 0, unknown = 0
  let pendingLength = 0, pendingLoss = 0, pendingGap = 0, largest = 0
  let largestGap: string | null = null
  for (const section of report.segments) {
    const { segment, width, spans } = section
    const site = sites.get(segment) ?? invalid()
    const length = site.lengthMm ?? invalid()
    if (sections.has(segment) || length !== section.lengthMm || length > 1000000 || length < minSpanMm
      || !Number.isSafeInteger(width) || width < 8 || width > 1024 || width > length
      || !Array.isArray(spans) || spans.length > width) invalid()
    const requiredColumns = minimumLossColumns(length, width, minSpanMm)
    const intervals = []
    let offset = 0, loss = 0, gap = 0
    for (const span of spans) {
      const { start, end, fromMm, toMm } = span
      if (start !== offset || !Number.isSafeInteger(end) || end <= start || end > width
        || fromMm !== Math.round(start * length / width) || toMm !== Math.round(end * length / width)) invalid()
      offset = end
      const state = label(span.state, states)
      if ((state === 'loss' && end - start < requiredColumns)
        || (state === 'short-loss' && end - start >= requiredColumns)) invalid()
      if (state === 'stable') continue
      if (state === 'loss') loss += toMm - fromMm
      else gap += toMm - fromMm
      const reason = state === 'loss' ? 'Contrast loss' : 'Unknown · ' + state.replaceAll('-', ' ')
      intervals.push(fromMm / 1000 + ' to ' + toMm / 1000 + ' m · ' + reason)
    }
    const prediction = loss ? 'flagged' : gap ? 'unknown' : 'clear'
    if (offset !== width || loss !== section.flaggedMm || gap !== section.unknownMm
      || prediction !== section.prediction || prediction !== observations.get(segment)) invalid()
    if (site.finding === 'unchecked') {
      pendingLength += length
      pendingLoss += loss
      pendingGap += gap
      if (gap > largest) {
        largest = gap
        largestGap = site.sample
      }
    }
    total += length
    flagged += loss
    unknown += gap
    const measurements = splitGaps(site.gaps, spans)
    for (const gap of measurements) {
      measured.gaps++
      measured.measuredMm += gap.toMm - gap.fromMm
      measured.lossMm += gap.lossMm
      measured.stableMm += gap.stableMm
      measured.unknownMm += gap.unknownMm
    }
    sections.set(segment, {
      measurements,
      pitchMm: Number((length / width).toFixed(2)), minSpanMm, requiredColumns,
      flaggedM: loss / 1000, unknownM: gap / 1000, intervals,
    })
  }
  if (report.lengthMm !== total || report.flaggedMm !== flagged || report.unknownMm !== unknown) invalid()
  const pending = {
    unknownM: pendingGap / 1000,
    flaggedM: pendingLoss / 1000,
    stableM: (pendingLength - pendingLoss - pendingGap) / 1000,
    largestGap,
  }
  return { sections, pending, measured, totalM: total / 1000, flaggedM: flagged / 1000, unknownM: unknown / 1000, stableM: (total - flagged - unknown) / 1000 }
}
