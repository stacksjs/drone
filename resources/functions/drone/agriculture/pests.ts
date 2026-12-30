import { isWgs84UtmCrs } from '../mapping/utm'
import { maxSupportedUtcMs, parseJsonSafe } from '../shared/browser-files'
import { sha256Hex } from '../shared/digest'
import { greenSample } from './green'
import { id, int, isCanonicalBase64, record } from './patrol-input'
import { scoutingWorksheet } from './scouting'

export const pestLimit = 16 * 1024 * 1024
export const pestHash = sha256Hex
function invalid(): never { throw new TypeError('Invalid pest survey evidence') }
function parse(text: string) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > pestLimit) invalid()
  return parseJsonSafe(text, invalid)
}
function time(value: unknown) { return int(value, 0, maxSupportedUtcMs) }
export function pestRoute(text: string) {
  const input = parse(text)
  const guarded = input !== null && typeof input === 'object' && Object.hasOwn(input, 'repeatChecks')
  const p = record(input, 'profile source field revision crop stage routeId crs westMm northMm cellMm width height samplesPerSide excessGreenDn minLossBp minZ100 minComparable minIouBp maxShiftMm alertCells maxGapMs maxBaselineAgeMs maxAgeMs' + (guarded ? ' repeatChecks' : ''))
  if (p.profile !== 'rgb-loss-v1' || (p.source !== 'field' && p.source !== 'synthetic' && p.source !== 'benchmark')
    || !isWgs84UtmCrs(p.crs)) invalid()
  const width = int(p.width, 1, 512), height = int(p.height, 1, 512), size = width * height
  const westMm = int(p.westMm, 100000000, 900000000), northMm = int(p.northMm, 0, 1e10)
  const cellMm = int(p.cellMm, 10, 100000), samplesPerSide = int(p.samplesPerSide, 2, 128)
  const local = guarded && p.repeatChecks !== null && typeof p.repeatChecks === 'object' && Object.hasOwn(p.repeatChecks, 'maxDistanceMm')
  const repeat = guarded ? record(p.repeatChecks, 'minLocations maxShiftMm' + (local ? ' maxDistanceMm' : '')) : null
  if (size > 10000 || size * samplesPerSide ** 2 > 500000 || westMm + width * cellMm > 900000000 || northMm < height * cellMm) invalid()
  return {
    profile: p.profile, source: p.source, field: id(p.field), revision: id(p.revision), crop: id(p.crop), stage: id(p.stage), routeId: id(p.routeId),
    crs: p.crs, westMm, northMm, cellMm, width, height, samplesPerSide, routeSha256: pestHash(text),
    excessGreenDn: int(p.excessGreenDn, 1, 506), minLossBp: int(p.minLossBp, 1, 10000), minZ100: int(p.minZ100, 1, 10000),
    minComparable: int(p.minComparable, 2, size), minIouBp: int(p.minIouBp, 1, 10000), maxShiftMm: int(p.maxShiftMm, 0, 1e8),
    alertCells: int(p.alertCells, 1, size), maxGapMs: int(p.maxGapMs, 1, 31536000000),
    repeatChecks: repeat ? {
      minLocations: int(repeat.minLocations, 1, 8192), maxShiftMm: int(repeat.maxShiftMm, 0, Math.floor((cellMm - 1) / 2)),
      ...(local ? { maxDistanceMm: int(repeat.maxDistanceMm, 1, 10000000) } : {}),
    } : undefined,
    maxBaselineAgeMs: int(p.maxBaselineAgeMs, 1, 31536000000), maxAgeMs: int(p.maxAgeMs, 1, 31536000000),
  }
}
type Plan = ReturnType<typeof pestRoute>

function capture(plan: Plan, raw: unknown) {
  const c = record(raw, 'sequence visitId captureId capturedAtMs calibrationId registrationId errorMm sha256 data')
  const sequence = int(c.sequence, 0, 1000000), visitId = id(c.visitId), captureId = id(c.captureId), capturedAtMs = time(c.capturedAtMs)
  const calibrationId = id(c.calibrationId), registrationId = id(c.registrationId), errorMm = int(c.errorMm, 0, 1e7)
  if (typeof c.data !== 'string') invalid()
  const n = plan.samplesPerSide, size = plan.width * plan.height, expectedBytes = size * n * n * 4
  if (!isCanonicalBase64(c.data, expectedBytes)) invalid()
  const data = Buffer.from(c.data, 'base64')
  if (data.length !== expectedBytes) invalid()
  const pixelSha256 = pestHash(data)
  const sha256 = pestHash(JSON.stringify([plan.routeSha256, sequence, visitId, captureId, capturedAtMs, calibrationId, registrationId, errorMm, pixelSha256]))
  if (sha256 !== c.sha256) invalid()
  const cover = new Int32Array(size)
  for (let i = 0; i < data.length; i += 4) {
    const x = (i / 4) % (plan.width * n), y = Math.floor(i / (4 * plan.width * n))
    const cell = Math.floor(y / n) * plan.width + Math.floor(x / n)
    const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!, valid = data[i + 3]!
    if (valid > 1) invalid()
    const sample = greenSample(r, g, b, plan.excessGreenDn)
    if (!valid || sample === -1) cover[cell] = -1
    else if (sample && cover[cell]! >= 0) cover[cell] = cover[cell]! + 1
  }
  return { sequence, visitId, captureId, capturedAtMs, calibrationId, registrationId, errorMm, sha256, pixelSha256, cover }
}
type Frame = ReturnType<typeof capture>
function metadata(frame: Frame) { return { ...frame, cover: Array.from(frame.cover) } }

interface Replay {
  history: string
  checkpoints: { comparisons: { from: number, to: number, locations: number, maxShiftMm: number, withinReach?: string }[] }
}

function repeatAlignment(plan: Plan, visit: number, replay?: Replay) {
  const limits = plan.repeatChecks
  if (!limits) return undefined
  const size = plan.width * plan.height
  const support = limits.maxDistanceMm === undefined ? null : new Uint8Array(size).fill(1)
  const checks = (visit === 1 ? [0] : [0, visit - 1]).map(from => {
    const pair = replay?.checkpoints.comparisons.find(row => row.from === from && row.to === visit)
    const locations = pair?.locations ?? 0, maxShiftMm = pair?.maxShiftMm ?? null
    if (support && pair) {
      if (!pair.withinReach || pair.withinReach.length !== size || /[^01]/.test(pair.withinReach)) invalid()
      for (let i = 0; i < size; i++) if (pair.withinReach[i] === '0') support[i] = 0
    }
    const reason = !replay ? 'replay-required' : locations < limits.minLocations ? 'insufficient-landmarks'
      : maxShiftMm === null || maxShiftMm > limits.maxShiftMm ? 'landmark-shift' : null
    return { from, to: visit, locations, maxShiftMm, reason }
  })
  const passed = checks.every(check => check.reason === null)
  const reach = support && passed ? { withinReach: support.join(''), outsideReach: size - support.reduce((a, b) => a + b, 0) } : undefined
  return { checks, passed, ...reach }
}

function segment(plan: Plan, baseline: Frame, frame: Frame, alignment: ReturnType<typeof repeatAlignment>) {
  const age = frame.capturedAtMs - baseline.capturedAtMs
  const issue = alignment?.passed === false ? 'repeat-alignment' : age > plan.maxBaselineAgeMs ? 'baseline-age' : baseline.calibrationId !== frame.calibrationId ? 'calibration'
    : 2 * (baseline.errorMm + frame.errorMm) >= plan.cellMm ? 'registration' : null
  const losses = Array.from(frame.cover, (value, i) => issue || alignment?.withinReach?.[i] === '0' || value < 0 || baseline.cover[i]! < 0 ? null : baseline.cover[i]! - value)
  let count = 0, sum = 0, squares = 0
  for (const v of losses) {
    if (v === null) continue
    count++
    sum += v
    squares += v * v
  }
  const samples = plan.samplesPerSide ** 2
  const variance = count * squares - sum ** 2
  const reason = issue ?? (count < plan.minComparable ? 'coverage' : variance === 0 ? 'no-contrast' : null)
  const belowRelativeThreshold: number[] = []
  const grid = losses.map((v, cell) => {
    if (reason || v === null) return -1
    if (v * 10000 < plan.minLossBp * samples) return 0
    // Compare squared, positive, population z scores exactly at the configured threshold.
    const delta = count * v - sum
    if (delta > 0 && BigInt(delta) ** 2n * 10000n >= BigInt(variance) * BigInt(plan.minZ100) ** 2n) return 1
    // As a loss spreads, the field average can catch up without any recovery.
    belowRelativeThreshold.push(cell)
    return -1
  })
  return { grid, reason, comparable: count, losses, samplesPerCell: samples, unknown: grid.filter(n => n < 0).length,
    ...(belowRelativeThreshold.length ? { belowRelativeThreshold } : {}) }
}

function patches(plan: Plan, grid: number[], reason: string | null, losses: (number | null)[]) {
  const { width, height, cellMm } = plan
  const labels = new Int32Array(grid.length)
  const patches = []
  for (let start = 0; start < grid.length; start++) {
    if (grid[start] !== 1 || labels[start]) continue
    const label: number = patches.length + 1
    const cells = [start], neighbours = new Set<number>()
    labels[start] = label
    let sx = 0, sy = 0
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i]!, x = cell % width, y = Math.floor(cell / width)
      sx += x
      sy += y
      for (const k of [x ? cell - 1 : -1, x + 1 < width ? cell + 1 : -1, y ? cell - width : -1, y + 1 < height ? cell + width : -1]) {
        if (k < 0) continue
        if (grid[k] !== 1) neighbours.add(k)
        else if (!labels[k]) { labels[k] = label; cells.push(k) }
      }
    }
    const eastMm = plan.westMm + (sx / cells.length + 0.5) * cellMm
    const northMm = plan.northMm - (sy / cells.length + 0.5) * cellMm
    // A cell below the relative threshold was measured, so it hides nothing about this patch.
    const incomplete = [...neighbours].some(n => reason !== null || losses[n] === null)
    // The centroid can lie in a hole. Pick a real cell for the field walk.
    cells.sort((a, b) => a - b)
    const distance = (k: number) => (k % width * cells.length - sx) ** 2 + (Math.floor(k / width) * cells.length - sy) ** 2
    const target = cells.reduce((a, b) => distance(a) <= distance(b) ? a : b)
    const inspection = { cell: target, eastMm: plan.westMm + (target % width + 0.5) * cellMm, northMm: plan.northMm - (Math.floor(target / width) + 0.5) * cellMm }
    // Disjoint row rectangles exactly cover the patch, preserving any holes.
    const rings = []
    for (let i = 0; i < cells.length;) {
      const cell = cells[i]!, row = Math.floor(cell / width)
      let j = i + 1
      while (j < cells.length && cells[j] === cell + j - i && Math.floor(cells[j]! / width) === row) j++
      const w = plan.westMm + cell % width * cellMm, e = w + (j - i) * cellMm
      const n = plan.northMm - row * cellMm, s = n - cellMm
      rings.push([[w, n], [w, s], [e, s], [e, n], [w, n]])
      i = j
    }
    patches.push({ label, cells, eastMm, northMm, incomplete, rings, inspection, areaM2: cells.length * cellMm ** 2 / 1e6, trackId: '', association: '', parents: [] as string[] })
  }
  return { labels, patches }
}
type Layer = ReturnType<typeof segment> & ReturnType<typeof patches> & { frame: Frame }
interface Crossing { alertId: string, trackId: string, visitId: string, capturedAtMs: number, beforeCells: number, afterCells: number }

function associate(plan: Plan, last: Layer | null, next: Layer, gap: boolean, chain: string) {
  const links = next.patches.map(() => new Map<number, number>())
  const children = new Int32Array((last?.patches.length ?? 0) + 1)
  const events: Crossing[] = []
  // Field-wide z scores are comparable only over the same supported cells.
  const supportChanged = last && last.losses.some((v, i) => (v === null) !== (next.losses[i] === null))
  if (last && !gap) {
    for (const patch of next.patches) {
      const counts = links[patch.label - 1]!
      for (const index of patch.cells) {
        const parent = last.labels[index]!
        if (parent) counts.set(parent, (counts.get(parent) ?? 0) + 1)
      }
      for (const parent of counts.keys()) children[parent] = children[parent]! + 1
    }
  }
  for (const patch of next.patches) {
    const counts = links[patch.label - 1]!
    patch.trackId = pestHash(JSON.stringify([chain, patch.label]))
    patch.parents = [...counts.keys()].map(k => last!.patches[k - 1]!.trackId)
    if (patch.incomplete) { patch.association = 'occluded'; continue }
    if (!last || gap) { patch.association = gap ? 'gap' : 'initial'; continue }
    if (supportChanged) { patch.association = 'changed-coverage'; continue }
    if (counts.size !== 1) { patch.association = counts.size ? 'merge' : 'new'; continue }
    const [k, intersection] = [...counts][0]!
    const before = last.patches[k - 1]!
    if (children[k]! > 1) { patch.association = 'split'; continue }
    if (before.incomplete || patch.cells.some(c => last.reason !== null || last.losses[c] === null) || before.cells.some(c => next.reason !== null || next.losses[c] === null)) {
      patch.association = 'occluded'
      continue
    }
    const union = before.cells.length + patch.cells.length - intersection
    if (intersection * 10000 < union * plan.minIouBp || Math.hypot(before.eastMm - patch.eastMm, before.northMm - patch.northMm) > plan.maxShiftMm) {
      patch.association = 'weak-overlap'
      continue
    }
    patch.trackId = before.trackId
    patch.association = 'continued'
    if (before.cells.length < plan.alertCells && patch.cells.length >= plan.alertCells) {
      const { visitId, capturedAtMs } = next.frame
      events.push({ alertId: pestHash(JSON.stringify([chain, patch.trackId])), trackId: patch.trackId, visitId, capturedAtMs, beforeCells: before.cells.length, afterCells: patch.cells.length })
    }
  }
  return events
}

export function analyzePests(routeText: string, historyText: string, asOfMs: number, replay?: Replay) {
  time(asOfMs)
  if (replay && replay.history !== historyText) invalid()
  const plan = pestRoute(routeText)
  const history = record(parse(historyText), 'routeSha256 visits')
  if (history.routeSha256 !== plan.routeSha256 || !Array.isArray(history.visits) || history.visits.length < 2 || history.visits.length > 64 || history.visits.length * plan.width * plan.height > 65536) invalid()
  const seen = new Set<string>(), visits = new Set<string>(), captures = new Set<string>()
  let baseline: Frame | undefined, last: Layer | null = null, chain = plan.routeSha256
  const timeline = [], crossings: Crossing[] = []
  for (let idx = 0; idx < history.visits.length; idx++) {
    const item = history.visits[idx]
    history.visits[idx] = null
    const frame = capture(plan, item)
    if (seen.has(frame.sha256)) continue
    if (visits.has(frame.visitId) || captures.has(frame.captureId) || frame.capturedAtMs > asOfMs) invalid()
    seen.add(frame.sha256)
    visits.add(frame.visitId)
    captures.add(frame.captureId)
    chain = pestHash(JSON.stringify([chain, frame.sha256]))
    if (!baseline) {
      if (frame.sequence !== 0) invalid()
      baseline = frame
      continue
    }
    const previous: Frame = last?.frame ?? baseline
    if (frame.sequence <= previous.sequence || frame.capturedAtMs <= previous.capturedAtMs) invalid()
    const gap = frame.sequence !== previous.sequence + 1 || frame.capturedAtMs - previous.capturedAtMs > plan.maxGapMs
    const alignment = repeatAlignment(plan, visits.size - 1, replay)
    const fields = segment(plan, baseline, frame, alignment)
    const layer: Layer = { ...fields, ...patches(plan, fields.grid, fields.reason, fields.losses), frame }
    crossings.push(...associate(plan, last, layer, gap, chain))
    timeline.push({ ...metadata(frame), gap, ...fields, alignment, patches: layer.patches })
    last = layer
  }
  if (!last || !baseline) invalid()
  const stale = asOfMs - last.frame.capturedAtMs > plan.maxAgeMs
  // A persistent crossing remains reviewable until recovery or loss of continuity.
  const latest = new Map(crossings.map(e => [e.trackId, e]))
  const alerts = stale ? [] : last.patches.flatMap(p => {
    const event = latest.get(p.trackId)
    return event && p.cells.length >= plan.alertCells ? [event] : []
  })
  const surveyId = 'p-' + pestHash(JSON.stringify([chain, asOfMs])).slice(0, 62)
  const rows = last.grid.map((n, i) => `cell-${i},${stale || n < 0 ? 'unknown' : n ? 'flagged' : 'clear'}`)
  const survey = [`scouting-v1,${plan.source},pest,${surveyId}`, 'sample,prediction', ...rows, ''].join('\n')
  const ambiguous = last.patches.some(p => !['new', 'initial', 'continued'].includes(p.association))
  const summary = {
    ...(plan.repeatChecks ? { alignment: timeline.at(-1)!.alignment } : {}),
    status: stale || last.unknown || timeline.at(-1)!.gap || ambiguous ? 'partial' : 'screened', source: plan.source,
    stale, unknownCells: stale ? last.grid.length : last.unknown, patches: last.patches.length,
    historicalCrossings: crossings.length, currentAlerts: alerts.length, surveySha256: scoutingWorksheet(survey).receipt.surveySha256,
    pestVerified: false, treatmentAuthorized: false,
  }
  return { report: { ...summary, plan, asOfMs, baseline: metadata(baseline), timeline, crossings, alerts, chain }, survey, summary }
}

export function pestReviews(report: ReturnType<typeof analyzePests>['report'], text?: string) {
  if (text === undefined) return []
  const { reviews } = record(parse(text), 'reviews')
  if (!Array.isArray(reviews) || reviews.length > 10000) invalid()
  const events = new Map(report.crossings.map(e => [e.alertId, e]))
  const seen = new Set<string>(), ids = new Set<string>()
  return reviews.map(item => {
    const r = record(item, 'alertId reviewId reviewer reviewedAtMs decision')
    if (typeof r.alertId !== 'string') invalid()
    const event = events.get(r.alertId) ?? invalid()
    const reviewId = id(r.reviewId), reviewedAtMs = time(r.reviewedAtMs), decision = r.decision
    if (seen.has(event.alertId) || ids.has(reviewId) || reviewedAtMs < event.capturedAtMs || reviewedAtMs > report.asOfMs
      || (decision !== 'inspect' && decision !== 'defer' && decision !== 'dismiss')) invalid()
    seen.add(event.alertId)
    ids.add(reviewId)
    return { reviewId, alertId: event.alertId, reviewer: id(r.reviewer), reviewedAtMs, decision }
  })
}
