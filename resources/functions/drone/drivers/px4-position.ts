import { createHash } from 'node:crypto'

export const positionCsvLimit = 16 * 1024 * 1024
const flags = ['xy_valid', 'z_valid', 'v_xy_valid', 'v_z_valid']
const counters = ['xy_reset_counter', 'z_reset_counter', 'vxy_reset_counter', 'vz_reset_counter']
const vectors = ['x', 'y', 'z', 'vx', 'vy', 'vz']
const required = ['timestamp', 'timestamp_sample', 'dead_reckoning', ...flags, ...counters, ...vectors]

function invalid(): never { throw new TypeError('Invalid PX4 timing evidence') }
function uint(text: string, max = Number.MAX_SAFE_INTEGER) {
  if (!/^(0|[1-9]\d{0,15})$/.test(text) || Number(text) > max) invalid()
  return Number(text)
}

function numericRows(csv: string, required: string[]) {
  if (typeof csv !== 'string' || Buffer.byteLength(csv) > positionCsvLimit || /[^\x20-\x7e\r\n]/.test(csv)) invalid()
  const [header, ...rows] = csv.replaceAll('\r\n', '\n').replace(/\n$/, '').split('\n', 100002)
  const fields = header!.split(',', 129)
  const index = new Map(fields.map((field, i) => [field, i]))
  if (fields.length > 128 || fields.length !== index.size || fields.some(field => !/^[a-z][a-z0-9_]*(\[\d+\])?$/.test(field))
    || required.some(field => !index.has(field)) || !rows.length || rows.length > 100000) invalid()

  function read(line: string) {
    const values = line.split(',', fields.length + 1)
    if (values.length !== fields.length || values.some(value => value.length > 64 || !/^(?:-?(?:inf|(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)|nan)$/.test(value))) invalid()
    return (field: string) => values[index.get(field)!]!
  }
  return { rows, read }
}

// Compare controller timestamps only. The receiver stamp says nothing about
// when EKF2 consumed the observation or whether it actually fused it.
function gpsTiming(csv: string, limitUs: number, updates: number[]) {
  if (!Number.isSafeInteger(limitUs) || limitUs < 0) invalid()
  const { rows, read } = numericRows(csv, ['timestamp', 'timestamp_sample', 'device_id', 'fix_type', 'vel_ned_valid'])
  let previous = 0, previousSample = 0, previousDevice = 0, maxGapUs = 0
  let missing = 0, equal = 0, changed = 0, noDevice = 0, invalidFix = 0, invalidVelocity = 0
  let next = 0, noPrior = 0, noSample = 0, overLimit = 0, flaggedRows = 0
  let peakUs = -1, positionRow = 0, gpsRowAtPeak = 0
  // Consume every GPS row, including rows outside the local update interval.
  // At a tie use the row with the same timestamp, never one from the future.
  function before(boundary: number, gpsRow: number) {
    while (next < updates.length && updates[next]! < boundary) {
      const update = updates[next++]!
      if (!gpsRow) noPrior++
      else if (!previousSample || previousSample === previous) noSample++
      else {
        const differenceUs = update - previousSample
        if (differenceUs > limitUs) overLimit++
        if (differenceUs > peakUs) {
          peakUs = differenceUs
          positionRow = next
          gpsRowAtPeak = gpsRow
        }
      }
    }
  }
  let lastKnown = 0
  for (const [i, line] of rows.entries()) {
    const get = read(line)
    const stamp = uint(get('timestamp')), sample = uint(get('timestamp_sample'))
    const device = uint(get('device_id'), 4294967295), fix = uint(get('fix_type'), 255)
    const velocity = uint(get('vel_ned_valid'), 1)
    if (stamp <= previous || sample > stamp || (sample && sample <= lastKnown)) invalid()
    before(stamp, i)
    if (i) maxGapUs = Math.max(maxGapUs, stamp - previous)
    const switched = i > 0 && device !== previousDevice
    const supportedFix = fix >= 3 && fix <= 6
    if (!sample) missing++
    else if (sample === stamp) equal++
    if (!device) noDevice++
    if (switched) changed++
    if (!supportedFix) invalidFix++
    if (!velocity) invalidVelocity++
    if (!sample || sample === stamp || !device || switched || !supportedFix || !velocity) flaggedRows++
    if (sample) lastKnown = sample
    previous = stamp
    previousSample = sample
    previousDevice = device
  }
  before(Infinity, rows.length)
  const largest = peakUs < 0 ? null : { positionRow, gpsRow: gpsRowAtPeak, differenceUs: peakUs }
  return {
    profile: 'px4-gps-timing-v1', sha256: createHash('sha256').update(csv).digest('hex'),
    rows: rows.length, flaggedRows, maxGapUs: rows.length > 1 ? maxGapUs : null,
    missingSample: missing, equalSample: equal, deviceChanges: changed, missingDevice: noDevice,
    unsupportedFix: invalidFix, invalidVelocity,
    updates: { limitUs, noPrior, noSample, overLimit, compared: updates.length - noPrior - noSample, largest },
    needsReview: Boolean(flaggedRows || noPrior || noSample || overLimit),
    sameBootVerified: false, fusionVerified: false, observationAgeVerified: false,
  }
}

// Both timestamps are from the controller. No host clock offset, packet
// association or bound on the age of a GNSS observation follows from this.
export function inspectPx4Position(csv: string, maxLagUs: number, gps?: { csv: string, limitUs: number }) {
  if (!Number.isSafeInteger(maxLagUs) || maxLagUs < 0) invalid()
  const { rows, read } = numericRows(csv, required)
  const updates: number[] = []
  let first = 0, last = 0, previousSample = 0, maxPublicationGapUs = 0, maxSampleGapUs = 0
  let minObservedUs = Infinity, maxObservedUs = 0, peakRow = 1, flaggedRows = 0
  const changes = new Map<string, number>()
  const concerns = new Map<string, { firstRow: number, rows: number }>()
  for (const [i, line] of rows.entries()) {
    const get = read(line)
    const published = uint(get('timestamp')), sample = uint(get('timestamp_sample'))
    if (published <= last || sample <= previousSample || sample > published) invalid()
    if (i === 0) first = published
    else {
      maxPublicationGapUs = Math.max(maxPublicationGapUs, published - last)
      maxSampleGapUs = Math.max(maxSampleGapUs, sample - previousSample)
    }
    last = published
    previousSample = sample
    if (gps) updates.push(sample)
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
    ...(gps && { gps: gpsTiming(gps.csv, gps.limitUs, updates) }),
    sourceAgeUpperBoundMs: null, positionHealthy: false, physicalCommands: false,
  }
}
