import { createHash } from 'node:crypto'

export const massSheetLimit = 8192
type Interval = { minMg: number, maxMg: number }

function intersect(a: Interval, b: Interval): Interval | null {
  const minMg = Math.max(a.minMg, b.minMg)
  const maxMg = Math.min(a.maxMg, b.maxMg)
  return minMg <= maxMg ? { minMg, maxMg } : null
}

function difference(a: Interval, b: Interval): Interval {
  return { minMg: a.minMg - b.maxMg, maxMg: a.maxMg - b.minMg }
}

/** Cross-check three static weighings of one unchanged aircraft and its removable equipment. */
export function inspectInstalledMass(csv: string) {
  const invalid = (): never => { throw new TypeError('Invalid installed mass worksheet') }
  if (typeof csv !== 'string' || csv.length > massSheetLimit) invalid()
  const rows = csv.replace(/\r\n/g, '\n').split('\n')
  if (rows.at(-1) === '') rows.pop()
  const header = rows.shift()
  if (header !== 'installed-mass-v1,synthetic' && header !== 'installed-mass-v1,bench') invalid()
  if (rows.shift() !== 'configuration,readingMg,errorBoundMg' || rows.length > 96) invalid()
  const samples = { before: 0, module: 0, installed: 0 }
  const ranges: Record<keyof typeof samples, Interval | null> = { before: null, module: null, installed: null }
  for (const row of rows) {
    const match = /^(before|module|installed),([1-9]\d{0,8}),([1-9]\d{0,8})$/.exec(row)
    if (!match) return invalid()
    const key = match[1] as keyof typeof samples
    const reading = Number(match[2]), error = Number(match[3])
    if (error >= reading) invalid()
    const interval = { minMg: reading - error, maxMg: reading + error }
    const prior = ranges[key]
    // A contradictory repeat invalidates this entire group, even if later readings agree.
    ranges[key] = samples[key] === 0 ? interval : prior && intersect(prior, interval)
    samples[key]++
  }
  const concerns: string[] = []
  for (const key of ['before', 'module', 'installed'] as const) {
    if (!samples[key]) invalid()
    if (!ranges[key]) concerns.push(key + '-readings-disagree')
  }
  const { before, module, installed } = ranges
  const increase = before && installed && difference(installed, before)
  const residual = increase && module && difference(increase, module)
  const common = increase && module && intersect(increase, module)
  if (increase && increase.minMg <= 0) concerns.push('positive-increase-unconfirmed')
  if (residual && residual.minMg > 0) concerns.push('increase-exceeds-module')
  if (residual && residual.maxMg < 0) concerns.push('increase-below-module')
  return {
    kind: 'installed-mass-review-v1', source: header === 'installed-mass-v1,bench' ? 'declared-bench' : 'synthetic',
    sha256: createHash('sha256').update(csv).digest('hex'), samples, ranges, increase, residual, common, concerns,
    measurementsVerified: false, payloadLimitVerified: false, loadedEnduranceVerified: false, physicalFlightEnabled: false,
  }
}
