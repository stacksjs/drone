import { createHash } from 'node:crypto'

export const positionCsvLimit = 16 * 1024 * 1024
const flags = ['xy_valid', 'z_valid', 'v_xy_valid', 'v_z_valid']
const counters = ['xy_reset_counter', 'z_reset_counter', 'vxy_reset_counter', 'vz_reset_counter']
const vectors = ['x', 'y', 'z', 'vx', 'vy', 'vz']
const required = ['timestamp', 'timestamp_sample', 'dead_reckoning', ...flags, ...counters, ...vectors]

function invalid(): never { throw new TypeError('Invalid vehicle_local_position evidence') }
function uint(text: string, max = Number.MAX_SAFE_INTEGER) {
  if (!/^(0|[1-9]\d{0,15})$/.test(text) || Number(text) > max) invalid()
  return Number(text)
}

// Both timestamps are from the controller. No host clock offset, packet
// association or bound on the age of a GNSS observation follows from this.
export function inspectPx4Position(csv: string, maxLagUs: number) {
  if (!Number.isSafeInteger(maxLagUs) || maxLagUs < 0 || typeof csv !== 'string'
    || Buffer.byteLength(csv) > positionCsvLimit || /[^\x20-\x7e\r\n]/.test(csv)) invalid()
  const [header, ...rows] = csv.replaceAll('\r\n', '\n').replace(/\n$/, '').split('\n', 100002)
  const fields = header!.split(',', 129)
  const index = new Map(fields.map((field, i) => [field, i]))
  if (fields.length > 128 || fields.length !== index.size || fields.some(field => !/^[a-z][a-z0-9_]*(\[\d+\])?$/.test(field))
    || required.some(field => !index.has(field)) || !rows.length || rows.length > 100000) invalid()

  let first = 0, last = 0, previousSample = 0, maxPublicationGapUs = 0, maxSampleGapUs = 0
  let minObservedUs = Infinity, maxObservedUs = 0, peakRow = 1, flaggedRows = 0
  const changes = new Map<string, number>()
  const concerns = new Map<string, { firstRow: number, rows: number }>()
  for (const [i, line] of rows.entries()) {
    const values = line.split(',', fields.length + 1)
    if (values.length !== fields.length || values.some(value => value.length > 64 || !/^(?:-?(?:inf|(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)|nan)$/.test(value))) invalid()
    const get = (field: string) => values[index.get(field)!]!
    const published = uint(get('timestamp')), sample = uint(get('timestamp_sample'))
    if (published <= last || sample <= previousSample || sample > published) invalid()
    if (i === 0) first = published
    else {
      maxPublicationGapUs = Math.max(maxPublicationGapUs, published - last)
      maxSampleGapUs = Math.max(maxSampleGapUs, sample - previousSample)
    }
    last = published
    previousSample = sample
    const lag = published - sample
    minObservedUs = Math.min(minObservedUs, lag)
    if (lag > maxObservedUs) {
      peakRow = i + 1
      maxObservedUs = lag
    }
    const issues: string[] = []
    if (lag > maxLagUs) issues.push('sample-lag-exceeded')
    for (const name of flags) if (!uint(get(name), 1)) issues.push(name)
    if (uint(get('dead_reckoning'), 1)) issues.push('dead-reckoning')
    if (vectors.some(name => !Number.isFinite(Math.fround(Number(get(name)))))) issues.push('nonfinite-state')
    for (const field of counters) {
      const current = uint(get(field), 255)
      if (i && changes.get(field) !== current) issues.push(field)
      changes.set(field, current)
    }
    if (issues.length) flaggedRows++
    for (const reason of issues) {
      const item = concerns.get(reason) ?? { firstRow: i + 1, rows: 0 }
      item.rows++
      concerns.set(reason, item)
    }
  }
  return {
    profile: 'px4-position-timing-v1', sha256: createHash('sha256').update(csv).digest('hex'),
    rows: rows.length, flaggedRows, spanUs: last - first,
    maxPublicationGapUs: rows.length > 1 ? maxPublicationGapUs : null,
    maxSampleGapUs: rows.length > 1 ? maxSampleGapUs : null,
    sampleToPublication: { limitUs: maxLagUs, minObservedUs, maxObservedUs, peakRow },
    concerns: Array.from(concerns, ([reason, detail]) => ({ reason, ...detail })),
    sourceAgeUpperBoundMs: null, positionHealthy: false, physicalCommands: false,
  }
}
