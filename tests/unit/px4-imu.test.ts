import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { imuCsvLimit, inspectPx4Imu } from '../../resources/functions/drone/drivers/px4-imu'

const csv = readFileSync(join(import.meta.dir, '../fixtures/px4-imu.csv'), 'utf8')
const columns = csv.split('\n')[0]!.split(',')
function edit(...changes: [string, number | string][]) {
  const lines = csv.split('\n')
  const row = lines[2]!.split(',')
  for (const [key, value] of changes) {
    const column = columns.indexOf(key)
    if (column < 0) throw new Error('Unknown test column')
    row[column] = String(value)
  }
  lines[2] = row.join(',')
  return lines.join('\n')
}

test('PX4 status compares paired devices regardless of exported column order and keeps exact file identity', () => {
  const result = inspectPx4Imu(csv)
  expect(result).toMatchObject({ rows: 3, matchingRows: 3, spanUs: 400000, maxGapUs: 200000, concerns: [],
    boardVerified: false, disarmedVerified: false, physicalFlightEnabled: false,
    sha256: createHash('sha256').update(csv).digest('hex') })
  const reversed = csv.trimEnd().split('\n').map(line => line.split(',').reverse().join(',')).join('\r\n')
  expect(inspectPx4Imu(reversed)).toEqual({ ...result, sha256: createHash('sha256').update(reversed).digest('hex') })
  expect(inspectPx4Imu(edit(['accel_inconsistency_m_s_s[0]', '1.1e-05'])).matchingRows).toBe(3)
})

test('an intermediate fault remains visible after recovery even when both primary IDs look valid', () => {
  for (const [field, value, reason] of [
    ['accel_healthy[1]', 0, 'accel-unhealthy'],
    ['gyro_priority[0]', 0, 'gyro-zero-priority'],
    ['gyro_device_ids[1]', 0, 'gyro-expected-one-bmi088'],
    ['accel_device_ids[1]', 2490378, 'accel-expected-one-icm42688p'],
    ['gyro_device_ids[0]', 2490386, 'gyro-unexpected-device'],
    ['accel_device_ids[2]', 1310988, 'accel-unexpected-device'],
    ['gyro_healthy[3]', 1, 'gyro-inconsistent-empty-slot'],
    ['accel_device_id_primary', 0, 'accel-primary-missing'],
    ['gyro_device_id_primary', 6684682, 'gyro-primary-changed'],
  ] as const) {
    const result = inspectPx4Imu(edit([field, value]))
    expect(result.matchingRows).toBe(2)
    expect(result.concerns).toContainEqual({ reason, rows: 1, firstRow: 2 })
  }
  const drop = inspectPx4Imu(edit(['gyro_healthy[1]', 0]))
  expect(drop.devicesExpected.filter(sensor => sensor.healthyRows !== 3)).toEqual([
    { axis: 'gyro', id: 6684682, model: 'BMI088', uniqueRows: 3, healthyRows: 2 },
  ])
  const crossed = inspectPx4Imu(edit(['gyro_device_ids[0]', 6684682], ['gyro_device_ids[1]', 2490378]))
  expect(crossed.concerns.map(c => c.reason)).toEqual(['gyro-layout-changed', 'unpaired-slot'])
})

test('malformed or replayed PX4 rows invalidate the entire export', () => {
  for (const text of [csv.slice(0, csv.indexOf('\n')), '\uFEFF' + csv, csv + '\n', csv + 'x'.repeat(imuCsvLimit),
    csv.replace('gyro_priority[2]', 'gyro_priority[1]'), csv.replace('timestamp', 'time,stamp'),
    edit(['timestamp', 1000000]), edit(['timestamp', 999999]), edit(['timestamp', '9007199254740992']),
    edit(['gyro_healthy[0]', 2]), edit(['gyro_priority[0]', 256]), edit(['gyro_device_ids[0]', '0x26000a']),
    edit(['gyro_inconsistency_rad_s[1]', 'NaN']), edit(['gyro_inconsistency_rad_s[1]', '1e100'])])
    expect(() => inspectPx4Imu(text)).toThrow('Invalid PX4')
})

test('native IMU review distinguishes a sensor concern and a bad file without echoing private input', () => {
  const dir = mkdtempSync(join(tmpdir(), 'px4-imu-'))
  const file = join(dir, 'vendor-private.csv')
  function review(data: string) {
    writeFileSync(file, data)
    return spawnSync(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', 'telemetry:inspect-imu', file], { encoding: 'utf8', timeout: 30000 })
  }
  try {
    const loss = edit(['gyro_healthy[1]', 0])
    const result = review(loss)
    expect(result.status).toBe(2)
    expect(JSON.parse(result.stdout)).toEqual(inspectPx4Imu(loss))
    const invalid = review(csv + 'private-content')
    expect(invalid.status).toBe(1)
    expect(invalid.stdout).toBe('')
    expect(invalid.stderr.trim()).toBe('Cannot inspect PX4 sensors_status_imu CSV')
  }
  finally { rmSync(dir, { recursive: true, force: true }) }
}, 70000)
