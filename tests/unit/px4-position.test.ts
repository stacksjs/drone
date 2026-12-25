import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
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

const gps = readFileSync('tests/fixtures/px4-gps.csv', 'utf8')
const timing = (text: string, limitUs = 105000) => inspectPx4Position(csv, 2500, { csv: text, limitUs })

test('GPS lookup uses the local update, includes ties and excludes reports arriving before publication but after the update', () => {
  const report = timing(gps)
  expect(report.gps).toMatchObject({
    sha256: createHash('sha256').update(gps).digest('hex'), rows: 3, flaggedRows: 0,
    maxGapUs: 100001, needsReview: false, sameBootVerified: false, observationAgeVerified: false, fusionVerified: false,
    updates: { compared: 3, noPrior: 0, noSample: 0, overLimit: 0, largest: { positionRow: 2, gpsRow: 1, differenceUs: 105000 } },
  })
  expect(report.positionHealthy).toBe(false)
  expect(report.sourceAgeUpperBoundMs).toBeNull()
  expect(report.physicalCommands).toBe(false)
  expect(JSON.stringify(report)).not.toContain('12345678')
  expect(timing(gps, 104999).gps).toMatchObject({ needsReview: true, updates: { overLimit: 1 } })
  expect(timing(gps.replace('200001', '200000')).gps?.updates.largest?.differenceUs).toBe(10000)
})

test('a missing or equal GPS sample cannot inherit a previous time or imply zero lag', () => {
  const input = gps.replace('100000,95000', '100001,0').replace('300000,295000', '300000,300000')
  expect(timing(input).gps).toMatchObject({
    missingSample: 1, equalSample: 1, flaggedRows: 2, needsReview: true,
    updates: { compared: 0, noPrior: 1, noSample: 2, overLimit: 0, largest: null },
  })
  expect(timing(gps.replace('200001,190000', '200000,0')).gps?.updates.noSample).toBe(1)
})

test('all receiver records are checked even after the last update and problems count once per row', () => {
  expect(timing(gps + '310000,309000,0,8,0\n').gps).toMatchObject({
    flaggedRows: 1, needsReview: true, deviceChanges: 1, missingDevice: 1, unsupportedFix: 1, invalidVelocity: 1,
  })
  for (const row of ['300000,299999,1,3,1', '310000,310001,1,3,1', '310000,295000,1,3,1',
    '310000,0,1,3,1\n320000,290000,1,3,1', '310000,300000,4294967296,3,1', '310000,300000,1,3,2'])
    expect(() => timing(gps + row)).toThrow()
  for (const limit of [-1, NaN, 0.1, 2 ** 53]) expect(() => timing(gps, limit)).toThrow()
  expect(() => timing(csv)).toThrow()
})

test('position CLI needs the GPS file and limit together and preserves a timing concern on exit 2', () => {
  function inspect(...options: string[]) {
    return spawnSync(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', 'telemetry:inspect-position',
      'tests/fixtures/px4-position.csv', '2500', ...options], { encoding: 'utf8', timeout: 30000 })
  }
  const file = ['--gps', 'tests/fixtures/px4-gps.csv']
  const publication = '--gps-publication-limit-us'
  for (const args of [[publication, '107500'], [...file, '--gps-limit-us', '105000', publication, '-1'], file, ['--gps-limit-us', '105000'], [...file, '--gps-limit-us', '0.5']]) {
    const rejected = inspect(...args)
    expect(rejected.status).toBe(1)
    expect(rejected.stdout).toBe('')
  }
  for (const limit of [107500, 107499, 0]) {
    const result = inspect(...file, '--gps-limit-us', '105000', publication, String(limit))
    expect(result.status).toBe(limit === 107500 ? 0 : 2)
    expect(JSON.parse(result.stdout)).toEqual(inspectPx4Position(csv, 2500, { csv: gps, limitUs: 105000, publicationLimitUs: limit }))
  }
  for (const limit of [105000, 104999]) {
    const result = inspect(...file, '--gps-limit-us', String(limit))
    expect(result.status).toBe(limit === 105000 ? 0 : 2)
    expect(JSON.parse(result.stdout)).toEqual(timing(gps, limit))
  }
}, 160000)

test('publication age uses the same preceding GPS record even if another arrived before publication', () => {
  const check = (publicationLimitUs: number) => inspectPx4Position(csv, 2500, { csv: gps, limitUs: 105000, publicationLimitUs })
  expect(timing(gps).gps).not.toHaveProperty('publications')
  expect(check(107500).gps).toMatchObject({
    needsReview: false, publications: { limitUs: 107500, compared: 3, overLimit: 0, largest: {
      gpsRow: 1, positionRow: 2, differenceUs: 107500, sampleToGpsStampUs: 5000,
      gpsStampToUpdateUs: 100000, updateToPublicationUs: 2500,
    } },
  })
  expect(check(107499).gps).toMatchObject({ needsReview: true, updates: { overLimit: 0 }, publications: { overLimit: 1 } })
  for (const bad of [Infinity, -1, 2 ** 53, 1.2]) expect(() => check(bad)).toThrow()
})

test('publication peak cannot combine maxima from different updates or invent a missing observation', () => {
  const separate = gps.replace('200001,190000', '200000,196000')
  const options = { csv: separate, limitUs: 5000, publicationLimitUs: 6500 }
  // The longest sample-to-update interval is on row 1. Rows 2 and 3 tie at publication.
  const result = inspectPx4Position(csv, 2500, options)
  expect(result.gps).toMatchObject({
    needsReview: false, updates: { largest: { positionRow: 1, differenceUs: 5000 } },
    publications: { overLimit: 0, largest: { positionRow: 2, gpsRow: 2, differenceUs: 6500, gpsStampToUpdateUs: 0 } },
  })
  const unavailable = gps.replace('100000,95000', '100001,0').replace('300000,295000', '300000,300000')
  expect(inspectPx4Position(csv, 2500, { ...options, csv: unavailable }).gps).toMatchObject({
    needsReview: true, updates: { noPrior: 1, noSample: 2 },
    publications: { compared: 0, overLimit: 0, largest: null },
  })
})
