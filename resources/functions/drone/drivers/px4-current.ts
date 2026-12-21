import { createHash } from 'node:crypto'
import { numericRows, uint } from './px4-csv'

const fields = ['timestamp', 'id', 'source', 'priority', 'connected', 'cell_count', 'voltage_v',
  'current_a', 'warning', 'faults', 'is_powering_off']

// Supplied PM02 V3 XT60 and 12 AWG leads. A span between samples cannot establish duty cycle.
const leads = { continuousA: 30, burstA: 60, burstExclusiveUs: 60000000 }

// Keep decimal readings for the comparison, but reject nonzero numbers
// that cannot be represented even as a nonzero PX4 float32.
function reading(text: string) {
  const raw = Number(text), value = Math.fround(raw)
  return Number.isFinite(value) && (value !== 0 || !/[1-9]/.test(text.split(/[eE]/)[0]!)) ? raw : NaN
}

function sampledPower(gapLimitUs: number, hasTemperature: boolean) {
  let pairs = 0, coveredUs = 0, wattUs = 0, ampUs = 0
  let previous: { stamp: number, watts: number, currentA: number } | null = null
  let peak: { row: number, watts: number } | null = null
  let minimumVoltage: { row: number, volts: number } | null = null
  let maximum: { row: number, celsius: number } | null = null
  let temperatures = 0, counterRows = 0, firstMah = 0, lastMah = 0

  function add(row: number, stamp: number, volts: number, currentA: number,
    mah: number, temperature: number, alert: boolean) {
    const watts = volts * currentA
    if (!peak || watts > peak.watts) peak = { row, watts }
    if (!minimumVoltage || volts < minimumVoltage.volts) minimumVoltage = { row, volts }
    if (Number.isFinite(temperature)) {
      temperatures++
      if (!maximum || temperature > maximum.celsius) maximum = { row, celsius: temperature }
    }
    let reset = false
    if (mah >= 0) {
      if (counterRows === 0) firstMah = mah
      else reset = mah < lastMah
      lastMah = mah
      counterRows++
    }
    // Keep point observations visible during alerts. Do not estimate
    // between those rows or across an apparent battery counter reset.
    if (alert || reset) previous = null
    else {
      if (previous && stamp - previous.stamp <= gapLimitUs) {
        const dt = stamp - previous.stamp
        pairs++
        coveredUs += dt
        wattUs += (previous.watts + watts) * dt / 2
        ampUs += (previous.currentA + currentA) * dt / 2
      }
      previous = { stamp, watts, currentA }
    }
    return reset
  }

  function report(rows: number, spanUs: number) {
    const completeSpan = pairs > 0 && coveredUs === spanUs
    const estimate = coveredUs ? { energyWh: wattUs / 3.6e9, chargeMah: ampUs / 3.6e6, meanWatts: wattUs / coveredUs } : null
    const deltaMah = lastMah - firstMah
    return {
      pairs, coveredUs, omittedUs: spanUs - coveredUs, completeSpan, peak, minimumVoltage, estimate,
      reportedCharge: completeSpan && estimate && counterRows === rows ? { deltaMah, differenceMah: deltaMah - estimate.chargeMah } : null,
      batteryTemperature: hasTemperature ? { rows: temperatures, maximum } : null,
      wiringTemperatureVerified: false, usableEnergyVerified: false,
    }
  }
  return { add, report, interrupt() { previous = null } }
}

export function inspectPx4Current(csv: string, gapLimitUs: number, observe?: (offsetUs: number, watts: number) => void) {
  if (!Number.isSafeInteger(gapLimitUs) || gapLimitUs <= 0) throw new TypeError('Invalid gap limit')
  const { rows, read, has } = numericRows(csv, fields)
  const load = sampledPower(gapLimitUs, has('temperature'))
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
    const currentA = reading(get('current_a')), voltage = reading(get('voltage_v'))
    const expected = id === 1 && source === 0 && priority === 0 && cells === 4
    const powered = connected && voltage > 0
    const measured = currentA >= 0
    if (!expected) flag('unexpected-battery-profile')
    if (!powered) flag('disconnected-or-invalid-voltage')
    if (!measured) flag('unavailable-discharge-current')
    if (!expected || !powered || !measured) {
      load.interrupt()
      start = 0
      continue
    }
    usableRows++
    observe?.(stamp - first, voltage * currentA)
    const reset = load.add(row, stamp, voltage, currentA, has('discharged_mah') ? reading(get('discharged_mah')) : NaN,
      has('temperature') ? reading(get('temperature')) : NaN, Boolean(warning || faults || off))
    if (reset) flag('discharge-counter-decreased')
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
    sampledLoad: load.report(rows.length, last - first),
    leads: { ...leads }, peak, longestAboveContinuous: longest,
    concerns: Array.from(concerns, ([reason, value]) => ({ reason, ...value })),
    calibrationVerified: false, powerPathVerified: false, physicalFlightEnabled: false,
  }
}
