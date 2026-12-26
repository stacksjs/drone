import { parseStrictJson, utf8ByteLengthWithin } from '../shared/browser-files'
import { isPlainRecord } from '../shared/plain-data'
import { splitGaps } from './fence-gaps'
import { minimumLossColumns } from './fence-sampling'
import type { GroundWalk } from './ground-client'
import { int } from './patrol-input'
import { invalid, label } from './scouting-input'

const states = ['stable', 'loss', 'short-loss', 'masked', 'missing-current', 'missing-reference', 'invalid-time',
  'stale-reference', 'stale-current', 'weak-reference', 'calibration', 'alignment', 'flat-image', 'uncertain'] as const

function gapCounts() {
  return { fullyFlagged: 0, partlyFlagged: 0, stable: 0, unknown: 0 }
}

// Reconcile the operator's interval report with the blind route and original survey.
// The returned ground finding describes a whole segment and cannot resolve a coverage gap.
export function fenceCoverage(text: string, walk: GroundWalk, observations: Map<string, string>) {
  if (typeof text !== 'string' || !utf8ByteLengthWithin(text, 8 * 1024 * 1024) || !walk.sites.length) invalid()
  let report: Record<string, unknown>
  try {
    const parsed = parseStrictJson(text)
    if (!isPlainRecord(parsed)) invalid()
    report = parsed
  }
  catch { invalid() }
  if (report.profile !== 'rail-contrast-v1' || report.surveySha256 !== walk.surveySha256
    || report.source !== walk.sites[0]!.source || report.damageVerified !== false
    || !Array.isArray(report.segments) || report.segments.length !== walk.sites.length || report.segments.length > 256) invalid()
  const minSpanMm = report.minSpanMm
  if (typeof minSpanMm !== 'number' || !Number.isSafeInteger(minSpanMm) || minSpanMm < 1) invalid()
  const reviewGapMm = report.reviewGapMm === undefined ? undefined : int(report.reviewGapMm, 1, 1000000)
  const grower = reviewGapMm === undefined ? undefined : {
    minimumMm: reviewGapMm, ...gapCounts(), belowMinimum: 0, unmeasuredPresent: 0,
    followUp: [] as string[],
  }
  const sites = new Map(walk.sites.map(site => [site.sample, site]))
  const sections = new Map<string, {
    measurements: ReturnType<typeof splitGaps>['measurements'], unflagged: ReturnType<typeof splitGaps>['unflagged'],
    pitchMm: number, minSpanMm: number, requiredColumns: number,
    flaggedM: number, unknownM: number, intervals: string[],
  }>()
  const measured = { gaps: 0, measuredMm: 0, lossMm: 0, stableMm: 0, unknownMm: 0 }
  const shorter = gapCounts(), atLeastMinimum = gapCounts()
  let longestStable: { sample: string, fromMm: number, toMm: number, lengthMm: number } | null = null
  let total = 0, flagged = 0, unknown = 0
  let pendingLength = 0, pendingLoss = 0, pendingGap = 0, largest = 0
  let largestGap: string | null = null
  for (const section of report.segments) {
    if (!isPlainRecord(section)) invalid()
    const { segment, width, spans } = section
    if (typeof segment !== 'string') invalid()
    const site = sites.get(segment) ?? invalid()
    const length = site.lengthMm ?? invalid()
    if (grower && grower.minimumMm > length) invalid()
    if (sections.has(segment) || length !== section.lengthMm || length > 1000000 || length < minSpanMm
      || typeof width !== 'number' || !Number.isSafeInteger(width) || width < 8 || width > 1024 || width > length
      || !Array.isArray(spans) || spans.length > width) invalid()
    const requiredColumns = minimumLossColumns(length, width, minSpanMm)
    const intervals = []
    let offset = 0, loss = 0, gap = 0
    for (const span of spans) {
      if (!isPlainRecord(span)) invalid()
      const { start, end, fromMm, toMm } = span
      if (start !== offset || typeof end !== 'number' || !Number.isSafeInteger(end) || end <= start || end > width
        || fromMm !== Math.round(start * length / width) || toMm !== Math.round(end * length / width)) invalid()
      offset = end
      const state = label(typeof span.state === 'string' ? span.state : undefined, states)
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
    const { measurements, unflagged } = splitGaps(site.gaps, spans)
    let revisit = false
    if (grower && site.finding === 'present' && !measurements.length) {
      grower.unmeasuredPresent++
      revisit = true
    }
    for (const gap of measurements) {
      const lengthMm = gap.toMm - gap.fromMm
      // Count each ground interval once. A flag elsewhere on this span
      // cannot cover it, and even a partial blind spot prevents scoring.
      const group = lengthMm < minSpanMm ? shorter : atLeastMinimum
      const category = gap.unknownMm ? 'unknown' : !gap.stableMm ? 'fullyFlagged' : gap.lossMm ? 'partlyFlagged' : 'stable'
      group[category]++
      if (grower) {
        if (lengthMm < grower.minimumMm) grower.belowMinimum++
        else {
          grower[category]++
          if (category !== 'fullyFlagged') revisit = true
        }
      }
      if (category === 'stable') {
        if (!longestStable || lengthMm > longestStable.lengthMm)
          longestStable = { sample: segment, fromMm: gap.fromMm, toMm: gap.toMm, lengthMm }
      }
      measured.gaps++
      measured.measuredMm += lengthMm
      measured.lossMm += gap.lossMm
      measured.stableMm += gap.stableMm
      measured.unknownMm += gap.unknownMm
    }
    if (revisit) grower?.followUp.push(segment)
    sections.set(segment, {
      measurements, unflagged,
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
  const gapReview = { minSpanMm, shorter, atLeastMinimum, longestStable, ...(grower && { grower }) }
  return { sections, pending, measured, gapReview, totalM: total / 1000, flaggedM: flagged / 1000, unknownM: unknown / 1000, stableM: (total - flagged - unknown) / 1000 }
}
