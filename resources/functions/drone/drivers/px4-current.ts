import { createHash } from 'node:crypto'
import { numericRows, uint } from './px4-csv'

const fields = ['timestamp', 'id', 'source', 'priority', 'connected', 'cell_count', 'voltage_v',
  'current_a', 'warning', 'faults', 'is_powering_off']

// Supplied PM02 V3 XT60 and 12 AWG leads. A span between samples cannot establish duty cycle.
const leads = { continuousA: 30, burstA: 60, burstExclusiveUs: 60000000 }

export function inspectPx4Current(csv: string, gapLimitUs: number) {
  if (!Number.isSafeInteger(gapLimitUs) || gapLimitUs <= 0) throw new TypeError('Invalid gap limit')
  const { rows, read } = numericRows(csv, fields)
  const concerns = new Map<string, { count: number, firstRow: number }>()
  let first = 0, last = 0, maxGapUs = 0, usableRows = 0
  let peak: { row: number, currentA: number } | null = null
  let start = 0, startRow = 0
  let longest: { firstRow: number, lastRow: number, spanUs: number } | null = null
  for (const [index, line] of rows.entries()) {
    const get = read(line), row = index + 1
    const stamp = uint(get('timestamp'))
    if (stamp <= last) throw new TypeError('Invalid battery timestamp')
    const flag = (reason: string) => {
      const issue = concerns.get(reason) ?? { count: 0, firstRow: row }
      issue.count++
      concerns.set(reason, issue)
    }
    if (!index) first = stamp
    else {
      maxGapUs = Math.max(maxGapUs, stamp - last)
      if (stamp - last > gapLimitUs) {
        flag('sample-gap')
        start = 0
      }
    }
    last = stamp
    const id = uint(get('id'), 255), source = uint(get('source'), 255), priority = uint(get('priority'), 255)
    const cells = uint(get('cell_count'), 255), connected = uint(get('connected'), 1)
    const warning = uint(get('warning'), 255), faults = uint(get('faults'), 65535), off = uint(get('is_powering_off'), 1)
    if (warning || faults || off) flag('battery-alert')
    const currentA = Number(get('current_a')), voltage = Number(get('voltage_v'))
    const expected = id === 1 && source === 0 && priority === 0 && cells === 4
    const powered = connected && Math.fround(voltage) > 0 && Number.isFinite(Math.fround(voltage))
    const measured = currentA >= 0 && Number.isFinite(Math.fround(currentA))
    if (!expected) flag('unexpected-battery-profile')
    if (!powered) flag('disconnected-or-invalid-voltage')
    if (!measured) flag('unavailable-discharge-current')
    if (!expected || !powered || !measured) {
      start = 0
      continue
    }
    usableRows++
    if (!peak || currentA > peak.currentA) peak = { row, currentA }
    if (currentA <= leads.continuousA) {
      start = 0
      continue
    }
    flag('above-continuous-rating')
    if (currentA > leads.burstA) flag('above-burst-rating')
    if (!start) {
      start = stamp
      startRow = row
    }
    const spanUs = stamp - start
    if (!longest || spanUs > longest.spanUs) longest = { firstRow: startRow, lastRow: row, spanUs }
    if (spanUs >= leads.burstExclusiveUs) flag('sample-span-at-least-burst-limit')
  }
  if (rows.length === 1) concerns.set('single-sample', { count: 1, firstRow: 1 })
  return {
    kind: 'px4-current-review-v1', sha256: createHash('sha256').update(csv).digest('hex'),
    rows: rows.length, usableRows, spanUs: last - first, gapLimitUs, maxGapUs: rows.length > 1 ? maxGapUs : null,
    leads: { ...leads }, peak, longestAboveContinuous: longest,
    concerns: Array.from(concerns, ([reason, value]) => ({ reason, ...value })),
    calibrationVerified: false, powerPathVerified: false, physicalFlightEnabled: false,
  }
}
