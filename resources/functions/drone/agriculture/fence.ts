import { minimumLossColumns } from './fence-sampling'
import { createHash } from 'node:crypto'
import { id, int, isCanonicalBase64, record } from './patrol-input'
import { scoutingWorksheet } from './scouting'

export const fenceByteLimit = 4 * 1024 * 1024
export function fenceDigest(text: string | Uint8Array) { return createHash('sha256').update(text).digest('hex') }
function invalid(): never { throw new TypeError('Invalid fence evidence') }
function parse(text: string) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > fenceByteLimit) invalid()
  return JSON.parse(text) as unknown
}
function point(value: unknown) {
  if (!Array.isArray(value) || value.length !== 2) invalid()
  return { eastMm: int(value[0], 100000000, 900000000), northMm: int(value[1], 0, 1e10) }
}
export interface FenceSegment {
  segment: string
  from: ReturnType<typeof point>
  to: ReturnType<typeof point>
  width: number
  lengthMm: number
}

export function fenceRoute(text: string) {
  const input = parse(text)
  const review = input && typeof input === 'object' && Object.hasOwn(input, 'reviewGapMm')
  const fields = 'profile source routeId revision crs maxReferenceAgeMs maxCurrentAgeMs minContrastDn minLossDn minSpanMm segments'
  const r = record(input, review ? fields + ' reviewGapMm' : fields)
  if (r.profile !== 'rail-contrast-v1' || (r.source !== 'field' && r.source !== 'benchmark' && r.source !== 'synthetic')
    || typeof r.crs !== 'string' || !/^EPSG:32[67](0[1-9]|[1-5][0-9]|60)$/.test(r.crs)
    || !Array.isArray(r.segments) || !r.segments.length || r.segments.length > 256) invalid()
  const segments = new Map<string, FenceSegment>()
  const minSpanMm = int(r.minSpanMm, 1, 1000000)
  const reviewGapMm = review ? int(r.reviewGapMm, 1, 1000000) : undefined
  let last: ReturnType<typeof point> | undefined
  for (const item of r.segments) {
    const s = record(item, 'segment from to width')
    const segment = id(s.segment), from = point(s.from), to = point(s.to), width = int(s.width, 8, 1024)
    const lengthMm = Math.round(Math.hypot(to.eastMm - from.eastMm, to.northMm - from.northMm))
    if (segments.has(segment) || lengthMm < Math.max(minSpanMm, width, reviewGapMm ?? 0) || lengthMm > 1000000
      || (last && (last.eastMm !== from.eastMm || last.northMm !== from.northMm))) invalid()
    // Collinear retracing would count the same fence length twice.
    for (const edge of segments.values()) {
      const dx = to.eastMm - from.eastMm, dy = to.northMm - from.northMm
      const cross = (p: typeof from) => dx * (p.northMm - from.northMm) - dy * (p.eastMm - from.eastMm)
      if (cross(edge.from) || cross(edge.to)) continue
      const axis = dx ? 'eastMm' : 'northMm'
      const low = Math.max(Math.min(from[axis], to[axis]), Math.min(edge.from[axis], edge.to[axis]))
      const high = Math.min(Math.max(from[axis], to[axis]), Math.max(edge.from[axis], edge.to[axis]))
      if (low < high) invalid()
    }
    segments.set(segment, { segment, from, to, width, lengthMm })
    last = to
  }
  return {
    profile: r.profile, source: r.source, routeId: id(r.routeId), revision: id(r.revision), crs: r.crs, routeSha256: fenceDigest(text),
    maxReferenceAgeMs: int(r.maxReferenceAgeMs, 1, 31536000000), maxCurrentAgeMs: int(r.maxCurrentAgeMs, 1, 31536000000),
    minContrastDn: int(r.minContrastDn, 1, 253), minLossDn: int(r.minLossDn, 1, 253), minSpanMm, segments,
    ...(reviewGapMm !== undefined && { reviewGapMm }),
  }
}
type Route = ReturnType<typeof fenceRoute>
interface View {
  captureId: string
  capturedAtMs: number
  calibrationId: string
  alignmentId: string
  registrationMilliPx: number
  errorDn: number
  sha256: string
  bytes: Buffer
}

function patrol(text: string, plan: Route, captures: Set<string>) {
  const input = record(parse(text), 'routeSha256 visitId views')
  if (input.routeSha256 !== plan.routeSha256 || !Array.isArray(input.views) || input.views.length > plan.segments.size) invalid()
  const views = new Map<string, View>()
  for (const item of input.views) {
    const v = record(item, 'segment captureId capturedAtMs calibrationId alignmentId registrationMilliPx errorDn sha256 strip')
    const key = id(v.segment), segment = plan.segments.get(key) ?? invalid(), captureId = id(v.captureId)
    if (views.has(key) || captures.has(captureId) || typeof v.strip !== 'string') invalid()
    const expectedBytes = segment.width * 10
    if (!isCanonicalBase64(v.strip, expectedBytes)) invalid()
    const bytes = Buffer.from(v.strip, 'base64'), sha256 = fenceDigest(bytes)
    // Nine grey rows followed by one binary visibility row, all start to end.
    if (bytes.length !== expectedBytes || sha256 !== v.sha256
      || bytes.subarray(segment.width * 9).some(mask => mask > 1)) invalid()
    captures.add(captureId)
    views.set(key, {
      captureId, capturedAtMs: int(v.capturedAtMs, 0, 8640000000000000), calibrationId: id(v.calibrationId), alignmentId: id(v.alignmentId),
      registrationMilliPx: int(v.registrationMilliPx, 0, 1000000), errorDn: int(v.errorDn, 0, 255), sha256, bytes,
    })
  }
  return { visitId: id(input.visitId), sha256: fenceDigest(text), views }
}

// Retain integer sums over three rows. A rail must stand out against BOTH flanks.
function contrast(view: View, width: number, x: number) {
  const pixel = (row: number) => view.bytes[row * width + x]!
  if (!pixel(9)) return null
  const sums = [0, 0, 0]
  for (let row = 0; row < 9; row++) {
    const value = pixel(row)
    if (!value || value === 255) return null
    const band = Math.floor(row / 3)
    sums[band] = sums[band]! + value
  }
  const upper = sums[1]! - sums[0]!, lower = sums[1]! - sums[2]!
  return Math.max(0, Math.min(upper, lower)) - Math.max(0, Math.min(-upper, -lower))
}

function compareColumn(plan: Route, prior: View, current: View, width: number, x: number) {
  const a = contrast(prior, width, x), b = contrast(current, width, x)
  if (a === null || b === null) return 'masked'
  if (Math.abs(a) - 6 * prior.errorDn < 3 * plan.minContrastDn) return 'weak-reference'
  const loss = Math.abs(a) - Math.sign(a) * b
  const uncertainty = 6 * (prior.errorDn + current.errorDn)
  if (loss - uncertainty >= 3 * plan.minLossDn) return 'loss'
  if (loss + uncertainty < 3 * plan.minLossDn) return 'stable'
  return 'uncertain'
}

function metadata(view?: View) {
  if (!view) return null
  const { bytes: _, ...details } = view
  return details
}

export function compareFence(routeText: string, earlier: string, later: string, asOfMs: number) {
  int(asOfMs, 0, 8640000000000000)
  const plan = fenceRoute(routeText), captures = new Set<string>()
  const reference = patrol(earlier, plan, captures), current = patrol(later, plan, captures)
  if (reference.visitId === current.visitId) invalid()
  const { segments, ...settings } = plan
  const results = [...segments.values()].map(segment => {
    const { width, lengthMm } = segment
    const a = reference.views.get(segment.segment), b = current.views.get(segment.segment)
    const gap = !a ? 'missing-reference' : !b ? 'missing-current'
      : a.capturedAtMs >= b.capturedAtMs || b.capturedAtMs > asOfMs ? 'invalid-time'
      : asOfMs - a.capturedAtMs > plan.maxReferenceAgeMs ? 'stale-reference'
      : asOfMs - b.capturedAtMs > plan.maxCurrentAgeMs ? 'stale-current'
      : a.calibrationId !== b.calibrationId ? 'calibration'
      : a.registrationMilliPx + b.registrationMilliPx >= 500 ? 'alignment' : null
    // Masked pixels cannot provide the variation needed to rule out a flat frame.
    let first: number | undefined, flat = true
    if (b) {
      for (let x = 0; flat && x < width; x++) {
        if (contrast(b, width, x) === null) continue
        first ??= b.bytes[x]
        for (let row = 0; row < 9; row++) if (b.bytes[row * width + x] !== first) flat = false
      }
    }
    const columns = Array.from({ length: width }, (_, x) => {
      if (gap) return gap
      const result = compareColumn(plan, a!, b!, width, x)
      return flat && result !== 'masked' ? 'flat-image' : result
    })
    const requiredColumns = minimumLossColumns(lengthMm, width, plan.minSpanMm)
    const spans = []
    const locate = (column: number) => ({
      eastMm: segment.from.eastMm + Math.round((segment.to.eastMm - segment.from.eastMm) * column / width),
      northMm: segment.from.northMm + Math.round((segment.to.northMm - segment.from.northMm) * column / width),
    })
    let flaggedMm = 0, unknownMm = 0
    for (let start = 0; start < width;) {
      let end = start + 1
      while (end < width && columns[end] === columns[start]) end++
      const fromMm = Math.round(start * lengthMm / width), toMm = Math.round(end * lengthMm / width)
      const state = columns[start] === 'loss' && end - start < requiredColumns ? 'short-loss' : columns[start]!
      if (state === 'loss') flaggedMm += toMm - fromMm
      else if (state !== 'stable') unknownMm += toMm - fromMm
      spans.push({ state, start, end, fromMm, toMm, ...(state === 'loss' ? { from: locate(start), to: locate(end) } : {}) })
      start = end
    }
    return {
      ...segment, reference: metadata(a), current: metadata(b), spans, flaggedMm, unknownMm,
      prediction: flaggedMm ? 'flagged' : unknownMm ? 'unknown' : 'clear',
    }
  })
  const surveyId = 'f-' + fenceDigest(JSON.stringify([plan.routeSha256, reference.sha256, current.sha256, asOfMs])).slice(0, 62)
  const survey = [`scouting-v1,${plan.source},fence-damage,${surveyId}`, 'sample,prediction', ...results.map(s => `${s.segment},${s.prediction}`), ''].join('\n')
  const total = (key: 'lengthMm' | 'unknownMm' | 'flaggedMm') => results.reduce((sum, s) => sum + s[key], 0)
  const summary = {
    lengthMm: total('lengthMm'), unknownMm: total('unknownMm'), flaggedMm: total('flaggedMm'),
    flaggedSegments: results.filter(s => s.flaggedMm).length, surveySha256: scoutingWorksheet(survey).receipt.surveySha256,
  }
  const report = {
    ...settings, ...summary, asOfMs, referenceVisit: reference.visitId, currentVisit: current.visitId,
    referenceSha256: reference.sha256, currentSha256: current.sha256, segments: results, damageVerified: false,
  }
  return { report, summary, survey, reference, current }
}

export function fenceDecisions(text: string | undefined, report: ReturnType<typeof compareFence>['report']) {
  if (text === undefined) return []
  const input = record(parse(text), 'surveySha256 decisions')
  if (input.surveySha256 !== report.surveySha256 || !Array.isArray(input.decisions) || input.decisions.length > report.segments.length) invalid()
  const seen = new Set<string>()
  return input.decisions.map(item => {
    const d = record(item, 'segment reviewer reviewedAtMs decision')
    const segment = id(d.segment), decision = d.decision
    if (seen.has(segment) || !report.segments.some(s => s.segment === segment)
      || (decision !== 'visit' && decision !== 'recapture' && decision !== 'defer')) invalid()
    seen.add(segment)
    return { segment, reviewer: id(d.reviewer), reviewedAtMs: int(d.reviewedAtMs, report.asOfMs, 8640000000000000), decision }
  })
}
