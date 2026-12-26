import { createHash } from 'node:crypto'

export const imuCsvLimit = 1024 * 1024
const slots = [0, 1, 2, 3]
const axes = ['accel', 'gyro'] as const

// PX4 v1.18.0 FMUv6C, first device per type on SPI1. BMI088 uses
// separate driver IDs for the accelerometer and gyroscope.
const icm = 0x26000a
const bosch = { accel: 0x6a000a, gyro: 0x66000a }
const fields = ['timestamp', ...axes.flatMap(axis => [
  axis + '_device_id_primary',
  ...['device_ids', axis === 'accel' ? 'inconsistency_m_s_s' : 'inconsistency_rad_s', 'healthy', 'priority']
    .flatMap(key => slots.map(i => axis + '_' + key + '[' + i + ']')),
])]

function invalid(): never { throw new Error('Invalid PX4 sensors_status_imu CSV') }
function uint(value: string, max: number) {
  if (!/^(0|[1-9]\d{0,15})$/.test(value) || Number(value) > max) invalid()
  return Number(value)
}

/** Compare recorded status only. No board identity, disarm state or live health can be inferred. */
export function inspectPx4Imu(text: string) {
  if (text.length > imuCsvLimit || /[^\x20-\x7e\r\n]/.test(text)) invalid()
  const [header, ...rows] = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n', 10002)
  const columns = header!.split(',', fields.length + 1)
  if (!rows.length || rows.length > 10000 || columns.length !== fields.length || !fields.every(field => columns.includes(field))) invalid()
  const indices = new Map(columns.map((key, index) => [key, index]))
  const concerns = new Map<string, { rows: number, firstRow: number }>()
  let first = 0, last = 0, maxGapUs = 0, matchingRows = 0
  const layout = new Map<string, string>()
  const primaryIds = new Map<string, number>()
  const devicesExpected = axes.flatMap(axis => [icm, bosch[axis]].map(id => ({
    axis, id, model: id === icm ? 'ICM42688P' : 'BMI088', uniqueRows: 0, healthyRows: 0,
  })))
  for (const [index, line] of rows.entries()) {
    const values = line.split(',', fields.length + 1)
    if (values.length !== fields.length) invalid()
    const get = (key: string) => values[indices.get(key)!]!
    const timestamp = uint(get('timestamp'), Number.MAX_SAFE_INTEGER)
    if (timestamp <= last) invalid()
    if (!index) first = timestamp
    else maxGapUs = Math.max(maxGapUs, timestamp - last)
    last = timestamp
    const problems = new Set<string>()
    const devices = axes.map((axis) => {
      const primary = uint(get(axis + '_device_id_primary'), 0xffffffff)
      if (!index) primaryIds.set(axis, primary)
      else if (primaryIds.get(axis) !== primary) problems.add(axis + '-primary-changed')
      const ids = slots.map((i) => {
        const field = (key: string) => get(axis + '_' + key + '[' + i + ']')
        const id = uint(field('device_ids'), 0xffffffff)
        const priority = uint(field('priority'), 255)
        const healthy = uint(field('healthy'), 1)
        const difference = field(axis === 'accel' ? 'inconsistency_m_s_s' : 'inconsistency_rad_s')
        const isNan = difference === 'nan'
        if (!isNan && (!/^(?:-?0(?:\.0+)?|(?:0|[1-9]\d*)(?:\.\d+)?)(?:[eE][+-]?\d+)?$/.test(difference) || !Number.isFinite(Math.fround(Number(difference))))) invalid()
        const numericDifference = isNan ? Number.NaN : (Number(difference) === 0 ? 0 : Number(difference))
        if (id === 0) {
          if (priority || healthy || (isNan ? false : numericDifference !== 0)) problems.add(axis + '-inconsistent-empty-slot')
        }
        else {
          if (id !== icm && id !== bosch[axis]) problems.add(axis + '-unexpected-device')
          if (!healthy) problems.add(axis + '-unhealthy')
          if (!priority) problems.add(axis + '-zero-priority')
          if (isNan) problems.add(axis + '-inconsistency-nan')
        }
        return id
      })
      if (!primary || !ids.includes(primary)) problems.add(axis + '-primary-missing')
      for (const expected of devicesExpected) {
        if (expected.axis !== axis) continue
        const slot = ids.indexOf(expected.id)
        if (slot < 0 || ids.lastIndexOf(expected.id) !== slot) {
          problems.add(axis + '-expected-one-' + expected.model.toLowerCase())
          continue
        }
        expected.uniqueRows++
        if (get(axis + '_healthy[' + slot + ']') === '1') expected.healthyRows++
      }
      const order = ids.join(',')
      if (index === 0) layout.set(axis, order)
      else if (layout.get(axis) !== order) problems.add(axis + '-layout-changed')
      return ids
    })
    for (const i of slots) {
      const accel = devices[0]![i]!, gyro = devices[1]![i]!
      if (accel === bosch.accel ? gyro !== bosch.gyro : accel !== gyro) problems.add('unpaired-slot')
    }
    if (!problems.size) matchingRows++
    for (const reason of problems) {
      const count = concerns.get(reason) ?? { rows: 0, firstRow: index + 1 }
      count.rows++
      concerns.set(reason, count)
    }
  }
  return {
    kind: 'px4-imu-review-v1', target: 'PX4 v1.18.0 FMUv6C ICM42688P + BMI088',
    sha256: createHash('sha256').update(text).digest('hex'),
    rows: rows.length, matchingRows, spanUs: last - first, maxGapUs: rows.length > 1 ? maxGapUs : null,
    devicesExpected,
    concerns: Array.from(concerns, ([reason, counts]) => ({ reason, ...counts })),
    boardVerified: false, disarmedVerified: false, physicalFlightEnabled: false,
  }
}
