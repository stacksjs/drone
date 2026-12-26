import { parseJsonSafe } from '../shared/browser-files'
import type { analyzeHerd } from './herd'
import { herdByteLimit, herdDigest } from './herd'
import { id, int, record } from './patrol-input'

type Report = ReturnType<typeof analyzeHerd>['report']
function invalid(): never { throw new TypeError('Invalid independent herd comparison') }

export interface HerdReferencePoint { pointId: string, eastMm: number, northMm: number }

export function compareHerdReferenceWithPoints(report: Report, text: string) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > herdByteLimit) invalid()
  const ref = record(parseJsonSafe(text, invalid), 'profile blockSha256 visitSha256 observerId independent fullBlock observedAtMs clockBoundMs positionBoundMm toleranceMm followUpSeconds headCount points')
  if (ref.profile !== 'herd-reference-v1' || ref.blockSha256 !== report.blockSha256 || ref.visitSha256 !== report.visitSha256
    || ref.independent !== true || typeof ref.fullBlock !== 'boolean' || !Array.isArray(ref.points)) invalid()
  const headCount = int(ref.headCount, 0, 100000)
  if (ref.points.length !== headCount || headCount * report.groups.length > 4194304) invalid()
  const observerId = id(ref.observerId), toleranceMm = int(ref.toleranceMm, 1, 10000)
  const followUpSeconds = int(ref.followUpSeconds, 0, 86400)
  const at = int(ref.observedAtMs, 0, report.asOfMs), clock = int(ref.clockBoundMs, 0, report.maxSkewMs)
  const positionBoundMm = int(ref.positionBoundMm, 0, 10000)
  if (at - clock < report.validFromMs || at + clock > Math.min(report.validUntilMs, report.asOfMs)
    || report.asOfMs - (at - clock) > report.maxAgeMs) invalid()
  const ids = new Set<string>(), locations = new Set<string>()
  const points: HerdReferencePoint[] = ref.points.map(value => {
    const p = record(value, 'pointId eastMm northMm')
    const pointId = id(p.pointId)
    const eastMm = int(p.eastMm, report.westMm, report.westMm + report.cellMm * report.width - 1)
    const northMm = int(p.northMm, report.northMm - report.cellMm * report.height + 1, report.northMm)
    const key = [eastMm, northMm].join(',')
    if (ids.has(pointId) || locations.has(key)) invalid()
    ids.add(pointId)
    locations.add(key)
    return { pointId, eastMm, northMm }
  })
  const frames = report.captures.filter(c => !c.reason)
  const spanMs = Math.max(at + clock, ...frames.map(c => c.latest)) - Math.min(at - clock, ...frames.map(c => c.earliest))
  const boundMm = positionBoundMm + Math.max(0, ...frames.map(c => c.positionBoundMm))
    + Math.ceil(spanMs * report.maxSpeedMmPerS / 1000)
  const evidence = { referenceSha256: herdDigest(text), observerId, headCount, followUpSeconds, toleranceMm,
    spanMs, boundMm, independenceAuthenticated: false, physicalAnimalVerified: false }
  const blocked = !ref.fullBlock ? 'partial-reference' : report.status !== 'screened' ? 'partial-screen'
    : spanMs > report.maxSkewMs ? 'time-skew' : boundMm > toleranceMm ? 'position-uncertainty' : null
  if (blocked) return { comparison: { ...evidence, status: blocked, scores: null, checks: null, missedPoints: null }, points }

  const degrees = new Uint32Array(points.length)
  const links = report.groups.map(group => {
    let count = 0, index = -1, distanceMm = Infinity
    for (const [i, p] of points.entries()) {
      const distance = Math.hypot(p.eastMm - group.eastMm, p.northMm - group.northMm)
      if (distance - boundMm > toleranceMm) continue
      degrees[i] = degrees[i]! + 1
      count++
      index = i
      distanceMm = distance
    }
    return { label: group.label, count, index, distanceMm }
  })
  const checks = links.map(({ label, count, index, distanceMm }) => {
    if (!count) return { label, result: 'false-positive', pointId: null, distanceMm: null }
    if (count !== 1 || degrees[index] !== 1 || distanceMm + boundMm > toleranceMm)
      return { label, result: 'ambiguous', pointId: null, distanceMm: null }
    return { label, result: 'matched', pointId: points[index]!.pointId, distanceMm }
  })
  const missedPoints = points.filter((_, i) => !degrees[i]).map(p => p.pointId)
  if (checks.some(c => c.result === 'ambiguous'))
    return { comparison: { ...evidence, status: 'ambiguous', scores: null, checks, missedPoints }, points }
  const matched = checks.filter(c => c.result === 'matched').length
  const scores = { matched, falsePositives: checks.length - matched, missed: missedPoints.length,
    precision: checks.length ? matched / checks.length : null, recall: headCount ? matched / headCount : null }
  return { comparison: { ...evidence, status: 'compared', scores, checks, missedPoints }, points }
}

/** Compare simultaneous locations, never animal identities. Only isolated, certain one-to-one edges count. */
export function compareHerdReference(report: Report, text: string) {
  return compareHerdReferenceWithPoints(report, text).comparison
}

/** Only scored pairs belong on either operator map. Round their separation bounds outwards. */
export function herdMapMatches(comparison: ReturnType<typeof compareHerdReference>) {
  const matches = new Map<string, { label: number, distanceMm: number, minDistanceMm: number, maxDistanceMm: number }>()
  if (!comparison.scores) return matches
  for (const { label, pointId, distanceMm } of comparison.checks) {
    if (pointId === null || distanceMm === null) continue
    matches.set(pointId, {
      label, distanceMm,
      minDistanceMm: Math.max(0, Math.floor(distanceMm - comparison.boundMm)),
      maxDistanceMm: Math.ceil(distanceMm + comparison.boundMm),
    })
  }
  return matches
}
