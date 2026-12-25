import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectPx4Compass } from '../../resources/functions/drone/drivers/px4-compass'

const csv = readFileSync('tests/fixtures/px4-compass.csv', 'utf8')
const other = csv.replaceAll('396809', '723977')

test('one logged instance must match the requested external M10 driver, address and bus', () => {
  for (const [text, sku, chip] of [[csv, '12040', 'IST8310'], [other, '12093', 'IST8308']] as const) {
    const input = text.replaceAll('\n', '\r\n')
    expect(inspectPx4Compass(input, sku)).toMatchObject({
      sha256: createHash('sha256').update(input).digest('hex'), expected: { sku, chip },
      matchingIds: 3, maxGapUs: 1000200, concerns: [], hardwareVerified: false, headingVerified: false, physicalFlightEnabled: false,
    })
    expect(inspectPx4Compass(text, sku === '12040' ? '12093' : '12040').concerns)
      .toEqual([{ reason: 'other-m10-profile', count: 3, firstRow: 1 }])
  }
  for (const id of [396321, 466977, 396817, 197388, 197644, 0]) {
    const report = inspectPx4Compass(csv.replaceAll('396809', String(id)), '12040')
    expect(report.matchingIds).toBe(0)
    expect(report.concerns).toEqual([{ reason: id === 396321 || id === 466977 ? 'onboard-compass' : 'unrecognized-device', count: 3, firstRow: 1 }])
  }
})

test('a final matching row cannot erase a changed device, stale sample or cumulative errors', () => {
  const text = csv.replace('2000000,396809', '1000000,396321').replace('0.42,nan,0', 'nan,inf,2')
  const report = inspectPx4Compass(text, '12040')
  expect(report.matchingIds).toBe(2)
  expect(report.concerns).toEqual(['sample-time-not-advancing', 'device-changed', 'onboard-compass',
    'driver-error-counter', 'invalid-field-vector', 'invalid-temperature'].map(reason => ({ reason, count: 1, firstRow: 2 })))
  for (const xyz of ['0,0,0', '1e50,0.1,0.2', 'inf,0.1,-0.2']) {
    const input = csv.replace('0.21,-0.02,0.41', xyz)
    expect(inspectPx4Compass(input, '12040').concerns[0]?.reason).toBe('invalid-field-vector')
  }
})

test('reject unrelated or extended schemas, malformed counters and time travel', () => {
  for (const file of [csv.replace('timestamp_sample', 'timestamp'), csv.trim().split('\n').map(row => row + ',is_external').join('\n'),
    csv.replace('2000200', '1000200'), csv.replace('1000000', '1000201'), csv.replace('396809', '4294967296'),
    csv.replace('nan,0', 'nan,-1'), csv.replace('0.21', '1,2'), csv + '\n', csv.split('\n')[0]!, '\uFEFF' + csv])
    expect(() => inspectPx4Compass(file, '12040')).toThrow()
  for (const sku of ['12086', '12042', '012040', '']) expect(() => inspectPx4Compass(csv, sku)).toThrow()
})

test('standalone compass review distinguishes a mismatch from a malformed private file', () => {
  const root = mkdtempSync(join(tmpdir(), 'mag-review-'))
  const file = join(root, 'private.csv')
  function run(text: string) {
    writeFileSync(file, text)
    return spawnSync(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', 'telemetry:inspect-compass', file, '12040'], { encoding: 'utf8', timeout: 30000 })
  }
  try {
    const result = run(other)
    expect(result.status).toBe(2)
    expect(JSON.parse(result.stdout)).toEqual(inspectPx4Compass(other, '12040'))
    const invalid = run(csv + 'private-content')
    expect(invalid.status).toBe(1)
    expect(invalid.stdout).toBe('')
    expect(invalid.stderr.trim()).toBe('Cannot inspect PX4 sensor_mag CSV or M10 reference')
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 70000)
