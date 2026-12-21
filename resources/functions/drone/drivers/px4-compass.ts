import { createHash } from 'node:crypto'
import { numericRows, uint } from './px4-csv'

// PX4 v1.18 FMUv6C. Bus type I2C = 1, bus number in bits 3..7,
// address in bits 8..15, driver type in bits 16..23.
const standard = { sku: '12040', chip: 'IST8310', deviceId: 0x060e09 }
const alternate = { sku: '12093', chip: 'IST8308', deviceId: 0x0b0c09 }
const fields = ['timestamp', 'timestamp_sample', 'device_id', 'x', 'y', 'z', 'temperature', 'error_count']

/** Inspect one sensor_mag instance. The CSV instance index is not a bus number. */
export function inspectPx4Compass(csv: string, sku: string) {
  const expected = sku === standard.sku ? standard : sku === alternate.sku ? alternate : null
  if (!expected) throw new TypeError('Unknown M10 reference')
  const { rows, read, columnCount } = numericRows(csv, fields)
  if (columnCount !== fields.length) throw new TypeError('Unexpected sensor_mag fields')
  const concerns = new Map<string, { count: number, firstRow: number }>()
  let last = 0, previousSample = 0, maxGapUs = 0, matchingIds = 0, firstId = 0
  for (const [index, line] of rows.entries()) {
    const get = read(line)
    const stamp = uint(get('timestamp')), sample = uint(get('timestamp_sample'))
    if (stamp <= last || sample > stamp) throw new TypeError('Invalid sensor_mag time')
    if (last) maxGapUs = Math.max(maxGapUs, stamp - last)
    last = stamp
    function flag(reason: string) {
      const entry = concerns.get(reason) ?? { count: 0, firstRow: index + 1 }
      entry.count++
      concerns.set(reason, entry)
    }
    if (!sample || sample <= previousSample) flag('sample-time-not-advancing')
    previousSample = Math.max(previousSample, sample)
    const id = uint(get('device_id'), 0xffffffff)
    if (!index) firstId = id
    if (id !== firstId) flag('device-changed')
    if (id === expected.deviceId) matchingIds++
    else if (id === 0x060c21 || id === 0x072021) flag('onboard-compass')
    else if (id === standard.deviceId || id === alternate.deviceId) flag('other-m10-profile')
    else flag('unrecognized-device')
    if (uint(get('error_count'), 0xffffffff)) flag('driver-error-counter')
    const vector = ['x', 'y', 'z'].map(key => Math.fround(Number(get(key))))
    if (!vector.every(Number.isFinite) || vector.every(v => v === 0)) flag('invalid-field-vector')
    if (get('temperature') !== 'nan' && !Number.isFinite(Math.fround(Number(get('temperature')))))
      flag('invalid-temperature')
  }
  return {
    sha256: createHash('sha256').update(csv).digest('hex'), expected: { ...expected },
    rows: rows.length, firstId, matchingIds, maxGapUs: rows.length > 1 ? maxGapUs : null,
    concerns: Array.from(concerns, ([reason, details]) => ({ reason, ...details })),
    hardwareVerified: false, headingVerified: false, physicalFlightEnabled: false,
  }
}
