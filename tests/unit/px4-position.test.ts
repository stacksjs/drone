import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { inspectPx4Position } from '../../resources/functions/drone/drivers/px4-position'

const csv = readFileSync('tests/fixtures/px4-position.csv', 'utf8')
const [header, ...rows] = csv.trimEnd().split('\n')
function change(index: number, edits: Record<string, string>) {
  return [header, ...rows.map((row, i) => i !== index ? row : row.split(',').map((field, j) =>
    edits[header!.split(',')[j]!] ?? field).join(','))].join('\n')
}

test('controller timing preserves the inclusive limit and never promotes live position health', () => {
  expect(inspectPx4Position(csv, 2500)).toEqual({
    profile: 'px4-position-timing-v1', sha256: createHash('sha256').update(csv).digest('hex'),
    rows: 3, flaggedRows: 0, spanUs: 200500, maxPublicationGapUs: 101500, maxSampleGapUs: 100000,
    sampleToPublication: { limitUs: 2500, minObservedUs: 1000, maxObservedUs: 2500, peakRow: 2 },
    concerns: [], sourceAgeUpperBoundMs: null, positionHealthy: false, physicalCommands: false,
  })
  expect(inspectPx4Position(csv, 2499).concerns).toEqual([{ reason: 'sample-lag-exceeded', firstRow: 2, rows: 1 }])
  const single = inspectPx4Position([header, rows[0]].join('\r\n'), 0)
  expect(single).toMatchObject({ rows: 1, maxPublicationGapUs: null, maxSampleGapUs: null, flaggedRows: 1 })
})

test('zero lag cannot hide dead reckoning, invalid axes, nonfinite state or a changed reset counter', () => {
  const input = change(2, { timestamp_sample: '301500', xy_valid: '0', v_z_valid: '0', dead_reckoning: '1',
    xy_reset_counter: '0', vz_reset_counter: '255', x: 'nan', z: 'inf' })
  const result = inspectPx4Position(input, 2500)
  expect(result.flaggedRows).toBe(1)
  expect(result.concerns.map(c => c.reason)).toEqual([
    'xy_valid', 'v_z_valid', 'dead-reckoning', 'nonfinite-state', 'xy_reset_counter', 'vz_reset_counter',
  ])
  expect(result.concerns.every(c => c.firstRow === 3 && c.rows === 1)).toBe(true)
})

test('read reordered pyulog fields without retaining location, raw time or unknown columns', () => {
  const source = csv.trim().split('\n').map((row, i) =>
    [...row.split(',').reverse(), i ? '12345.6789' : 'ref_lat'].join(',')).join('\r\n')
  const report = inspectPx4Position(source, 1000)
  expect(report.flaggedRows).toBe(2)
  expect(JSON.stringify(report)).not.toContain('12345.6789')
  expect(JSON.stringify(report)).not.toContain('301500')
})

test('reject future, missing, regressed, duplicate or rounded timing and malformed validity fields', () => {
  for (const input of [
    change(0, { timestamp_sample: '0' }), change(1, { timestamp_sample: '202501' }),
    change(1, { timestamp_sample: '100000' }), change(1, { timestamp_sample: '99000' }),
    change(1, { timestamp: '101000', timestamp_sample: '100001' }), change(2, { timestamp: '9007199254740992' }),
    change(1, { xy_valid: '2' }), change(1, { z_reset_counter: '256' }), change(1, { timestamp_sample: '1e4' }),
    csv.replace('xy_valid', 'z_valid'), csv.replace('timestamp_sample', 'other'), csv + 'bad\n', header!,
  ]) expect(() => inspectPx4Position(input, 2500)).toThrow()
  for (const limit of [-1, 0.1, NaN, Infinity]) expect(() => inspectPx4Position(csv, limit)).toThrow()
})
