import type { Reference } from './scouting-input'
import { invalid, label, lines, parseChecks, pestChecksLimit, references } from './scouting-input'

export type FenceGap = { fromMm: number, toMm: number }
export const gapHeader = 'sample,reference,gapsMm'

// Gaps describe only positive observations. No unmeasured rail is inferred intact.
export function measuredGaps(raw: string, length: number, finding: Reference) {
  if (!raw) return []
  const parts = raw.split('|')
  if (finding !== 'present' || parts.length > 64 || !Number.isSafeInteger(length) || length < 1 || length > 1000000) invalid()
  let previous = -1
  return parts.map(pair => {
    const match = /^(0|[1-9][0-9]{0,6})-([1-9][0-9]{0,6})$/.exec(pair)
    if (!match) invalid()
    const fromMm = Number(match[1]), toMm = Number(match[2])
    if (fromMm <= previous || toMm <= fromMm || toMm > length) invalid()
    previous = toMm
    return { fromMm, toMm }
  })
}

export function gapText(gaps: FenceGap[]) {
  return gaps.map(g => g.fromMm + '-' + g.toMm).join('|')
}

export function walkChecks(text: string) {
  if (!text.startsWith('fence-gaps-v1,')) return { ...parseChecks(text), ranges: null }
  const rows = lines(text, pestChecksLimit)
  const header = /^fence-gaps-v1,([0-9a-f]{64})$/.exec(rows[0]!)
  if (!header || rows[1] !== gapHeader || rows.length > 258) invalid()
  const truth = new Map<string, Reference>(), ranges = new Map<string, string>()
  for (const row of rows.slice(2)) {
    const fields = row.split(',')
    const sample = fields[0]
    if (fields.length !== 3 || !sample || !/^[a-z][a-z0-9-]{0,63}$/.test(sample) || truth.has(sample)) invalid()
    truth.set(sample, label(fields[1], references))
    if (fields[2]) ranges.set(sample, fields[2])
  }
  if (!ranges.size) invalid()
  return { surveySha256: header[1]!, truth, ranges, context: null, counts: null, countUnit: null }
}

export function splitGaps(gaps: FenceGap[], spans: (FenceGap & { state: string })[]) {
  let index = 0
  const unflagged: (FenceGap & { state: string })[] = []
  const measurements = gaps.map(({ fromMm, toMm }) => {
    let lossMm = 0, stableMm = 0, unknownMm = 0
    while (index < spans.length && spans[index]!.toMm <= fromMm) index++
    for (let i = index; i < spans.length && spans[i]!.fromMm < toMm; i++) {
      const span = spans[i]!
      const start = Math.max(fromMm, span.fromMm), end = Math.min(toMm, span.toMm)
      const length = end - start
      if (span.state === 'loss') {
        lossMm += length
        continue
      }
      unflagged.push({ fromMm: start, toMm: end, state: span.state })
      if (span.state === 'stable') stableMm += length
      else unknownMm += length
    }
    if (lossMm + stableMm + unknownMm !== toMm - fromMm) invalid()
    return { fromMm, toMm, lossMm, stableMm, unknownMm }
  })
  return { measurements, unflagged }
}
