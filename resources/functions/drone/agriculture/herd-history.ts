import { parseJsonSafe } from '../shared/browser-files'
import { analyzeHerdPatrol, herdByteLimit, herdDigest, parseHerdBlock } from './herd'
import type { analyzeHerd } from './herd'
import { int, record } from './patrol-input'

type Report = ReturnType<typeof analyzeHerd>['report']
type Group = Report['groups'][number]

function invalid(): never { throw new TypeError('Invalid thermal history') }

function windowOf(report: Report) {
  const frames = report.captures.filter(frame => !frame.reason)
  if (!frames.length) return null
  return {
    earliest: Math.min(...frames.map(c => c.earliest)), latest: Math.max(...frames.map(c => c.latest)),
    errorMm: Math.max(...frames.map(c => c.positionBoundMm)),
  }
}

function snapshot(report: Report) {
  const { visitId, visitSha256, status, rejection, missing, unseenCells, uncertainCells, currentHerd, captures } = report
  return {
    visitId, visitSha256, status, rejection, missing, unseenCells, uncertainCells, currentHerd, window: windowOf(report),
    captures: captures.map(({ captureId, sha256, reason }) => ({ captureId, sha256, reason })),
  }
}

// A signature can extend across several cells. Use the shortest distance
// between their outer boxes, retaining every plausible competitor.
function gapMm(a: Group, b: Group, cellMm: number) {
  const x = Math.max(0, a.bounds.left - b.bounds.right, b.bounds.left - a.bounds.right)
  const y = Math.max(0, a.bounds.top - b.bounds.bottom, b.bounds.top - a.bounds.bottom)
  return Math.hypot(x, y) * cellMm
}

function start(report: Report, group: Group) {
  return 't-' + herdDigest(JSON.stringify([report.visitSha256, group.label])).slice(0, 32)
}

function associate(before: Report, after: Report, ids: (string | null)[], maxGapMs: number) {
  const a = windowOf(before), b = windowOf(after)
  const elapsedMs = a && b ? b.latest - a.earliest : null
  const reason = before.status !== 'screened' || after.status !== 'screened' || !a || !b ? 'incomplete'
    : b.earliest <= a.latest ? 'time-overlap' : b.latest - a.earliest > maxGapMs ? 'gap' : null
  const reachMm = !reason && a && b ? (b.latest - a.earliest) * after.maxSpeedMmPerS / 1000 + a.errorMm + b.errorMm : null
  const incoming = new Uint32Array(after.groups.length), outgoing = new Uint32Array(before.groups.length)
  const parent = new Int32Array(after.groups.length).fill(-1)
  if (reachMm !== null) {
    for (let i = 0; i < before.groups.length; i++) {
      for (let j = 0; j < after.groups.length; j++) {
        if (gapMm(before.groups[i]!, after.groups[j]!, after.cellMm) > reachMm) continue
        incoming[j] = incoming[j]! + 1
        outgoing[i] = outgoing[i]! + 1
        parent[j] = i
      }
    }
  }
  const retained = new Set<number>()
  const observations = after.groups.map((group, j) => {
    const i = parent[j]!
    const unique = i >= 0 && incoming[j] === 1 && outgoing[i] === 1
    const trackId = unique ? ids[i]! : group.reason ? null : start(after, group)
    const association = reason ?? (unique ? 'continued' : i < 0 ? 'unmatched' : 'ambiguous')
    if (unique) retained.add(i)
    return {
      ...group, trackId, association, possibleParents: reachMm === null ? null : incoming[j],
      previousLabel: unique ? before.groups[i]!.label : null,
      persistentIsolationReview: unique && group.isolationReview && before.groups[i]!.isolationReview,
    }
  })
  const discontinued = before.groups.flatMap((group, i) => retained.has(i) ? [] : [{
    label: group.label, trackId: ids[i] ?? null, possibleSuccessors: reachMm === null ? null : outgoing[i],
  }])
  const complete = !reason && !discontinued.length && retained.size === observations.length
  return {
    ...snapshot(after), elapsedMs, reachMm, reason,
    complete, continued: retained.size, observations, discontinued,
  }
}

/** Short source-bound thermal sequences. Never carry a track through a
 * partial snapshot or infer an animal identity from a spatial match. */
export function herdHistory(block: string, current: Report, text: string) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > herdByteLimit) invalid()
  const input = record(parseJsonSafe(text, invalid), 'profile currentSha256 maxGapMs previous')
  if (input.profile !== 'thermal-sequence-v1' || input.currentSha256 !== current.visitSha256
    || !Array.isArray(input.previous) || !input.previous.length || input.previous.length > 31) invalid()
  const maxGapMs = int(input.maxGapMs, 1, current.maxAgeMs)
  const parsedBlock = parseHerdBlock(block)
  if (parsedBlock.blockSha256 !== current.blockSha256) invalid()
  const visits = new Set<string>(), captures = new Set<string>(), pixels = new Set<string>()
  const transitions = []
  let previous: Report | undefined, comparisons = 0
  let ids: (string | null)[] = []
  let initial
  const priorAsOfMs = (raw: unknown): number => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return current.asOfMs
    const caps = (raw as { captures?: unknown }).captures
    if (!Array.isArray(caps) || !caps.length) return current.asOfMs
    let latest = -Infinity
    for (const item of caps) {
      if (!item || typeof item !== 'object') return current.asOfMs
      const c = item as { capturedAtMs?: unknown, clockBoundMs?: unknown }
      if (typeof c.capturedAtMs !== 'number' || !Number.isSafeInteger(c.capturedAtMs)
        || typeof c.clockBoundMs !== 'number' || !Number.isSafeInteger(c.clockBoundMs) || c.clockBoundMs < 0) return current.asOfMs
      const upper = c.capturedAtMs + c.clockBoundMs
      if (upper > current.asOfMs) return current.asOfMs
      if (upper > latest) latest = upper
    }
    return Number.isFinite(latest) ? latest : current.asOfMs
  }
  for (let i = 0; i <= input.previous.length; i++) {
    const rawPrevious = i === input.previous.length ? null : input.previous[i]
    if (i < input.previous.length) input.previous[i] = null
    const report = i === input.previous.length
      ? current
      : analyzeHerdPatrol(parsedBlock, rawPrevious, priorAsOfMs(rawPrevious), { includeGrid: false }).report
    if (visits.has(report.visitId)) invalid()
    visits.add(report.visitId)
    for (const frame of report.captures) {
      const key = frame.tileId + ':' + frame.pixelSha256
      if (captures.has(frame.captureId) || pixels.has(key)) invalid()
      captures.add(frame.captureId)
      pixels.add(key)
    }
    if (!previous) {
      ids = report.groups.map(group => group.reason ? null : start(report, group))
      initial = {
        ...snapshot(report),
        observations: report.groups.map((group, index) => ({ ...group, trackId: ids[index] ?? null })),
      }
    }
    else {
      comparisons += previous.groups.length * report.groups.length
      if (comparisons > 16777216) invalid()
      const step = associate(previous, report, ids, maxGapMs)
      transitions.push(step)
      ids = step.observations.map(o => o.trackId)
    }
    previous = report
  }
  const last = transitions.at(-1)!
  return {
    profile: input.profile, historySha256: herdDigest(text), maxGapMs, initial, transitions,
    complete: transitions.every(step => step.complete), continued: last.continued,
    persistentIsolationReviews: last.observations.filter(o => o.persistentIsolationReview).length,
    identityAuthenticated: false,
  }
}
