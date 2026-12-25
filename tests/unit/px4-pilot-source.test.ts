import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'bun:test'
import { inspectPilotSource } from '../../resources/functions/drone/drivers/px4-pilot-source'

const sample = [
  '# Onboard parameters for Vehicle 1',
  '# Stack: PX4 Pro',
  '# Version: 1.18.0 Stable',
  '# Vehicle-Id Component-Id Name Value Type',
  '1\t1\tMAV_SYS_ID\t1\t6',
  '1\t1\tMAV_COMP_ID\t1\t6',
  '1\t1\tSYS_AUTOSTART\t4019\t6',
  '1\t1\tSYS_USB_AUTO\t2\t6',
  '1\t1\tUSB_MAV_MODE\t2\t6',
  '1\t1\tMAV_TYPE\t2\t6',
  '1\t1\tCOM_RC_IN_MODE\t0\t6',
  '1\t1\tCOM_RC_LOSS_T\t0.500000000000000000\t9',
  '1\t1\tCOM_FAIL_ACT_T\t5.0\t9',
  '1\t1\tCOM_RCL_EXCEPT\t0\t6',
  '1\t1\tNAV_RCL_ACT\t2\t6',
  '1\t100\tCAM_PRIVATE\t1234567\t6',
].join('\r\n')

test('PX4 export binds the exact bytes, isolates the autopilot and never verifies pilot authority', () => {
  const report = inspectPilotSource(sample)
  expect(report).toMatchObject({ concerns: [], source: 'rc-only', lossTimeoutSeconds: 0.5, pilotAuthorityVerified: false, physicalFlightEnabled: false })
  expect(report.usb).toEqual({ autoStart: 2, mavlinkMode: 2, vehicleType: 2, telemetryVerified: false })
  expect(report.sha256).not.toBe(inspectPilotSource(sample + '\r\n').sha256)
  expect(JSON.stringify(report)).not.toContain('1234567')
})

test('a passive Pi cannot supply the bytes PX4 auto-detection waits for', () => {
  for (const [value, concern] of [[0, 'usb-mavlink-autostart-disabled'], [1, 'usb-waits-for-host-bytes'], [3, 'review-usb-autostart']] as const) {
    const review = inspectPilotSource(sample.replace('SYS_USB_AUTO\t2', 'SYS_USB_AUTO\t' + value))
    expect(review.concerns).toEqual([concern])
    expect(review.usb.autoStart).toBe(value)
    expect(review.source).toBe('rc-only')
    expect(review.physicalFlightEnabled).toBe(false)
  }
  const generic = sample.replace('USB_MAV_MODE\t2', 'USB_MAV_MODE\t0').replace('MAV_TYPE\t2', 'MAV_TYPE\t0')
  expect(inspectPilotSource(generic).concerns).toEqual(['review-usb-mavlink-mode', 'review-vehicle-type'])
})

test('missing USB fields stay unknown even when another component reports matching values', () => {
  const other = sample.replace(/1\t1\t(SYS_USB_AUTO|USB_MAV_MODE|MAV_TYPE)/g, '1\t100\t$1')
  const review = inspectPilotSource(other)
  expect(review.usb).toEqual({ autoStart: null, mavlinkMode: null, vehicleType: null, telemetryVerified: false })
  expect(review.concerns).toEqual(['missing-usb-autostart', 'missing-usb-mavlink-mode', 'missing-vehicle-type'])
  for (const key of ['SYS_USB_AUTO', 'USB_MAV_MODE', 'MAV_TYPE']) {
    expect(() => inspectPilotSource(sample.replace(key + '\t2\t6', key + '\t2\t9'))).toThrow()
    expect(() => inspectPilotSource(sample + '\n1\t1\t' + key + '\t2\t6')).toThrow()
  }
})

test('only RC-only selects the independent receiver exclusively', () => {
  for (let mode = 1; mode <= 8; mode++) {
    const report = inspectPilotSource(sample.replace('MODE\t0', 'MODE\t' + mode))
    expect(report.concerns).toContain('manual-source-is-not-rc-only')
    if (mode === 3) expect(report.source).toBe('keep-first')
  }
  for (const [from, to] of [['1.18.0', '1.17.0'], ['4019', '4001'], ['EXCEPT\t0', 'EXCEPT\t4'], ['5.0', '0.0'], ['ACT\t2', 'ACT\t7'], ['0.500000000000000000', '0']] as const)
    expect(inspectPilotSource(sample.replace(from, to)).concerns.length).toBeGreaterThan(0)
})

test('reject ambiguous, malformed and incomplete evidence', () => {
  for (const [from, to] of [
    ['1\t1\tCOM_RC_IN', '1\t100\tCOM_RC_IN'], ['MAV_SYS_ID\t1', 'MAV_SYS_ID\t2'],
    ['MAV_COMP_ID\t1', 'MAV_COMP_ID\t2'], ['1\t100', '2\t100'], ['PX4 Pro', 'ArduPilot'],
    ['MODE\t0\t6', 'MODE\t0\t9'], ['MODE\t0', 'MODE\t9'], ['MODE\t0', 'MODE\t0.1'],
    ['MODE\t0', 'MODE\t'], ['0.500000000000000000', 'NaN'], ['\t9\r', '\t6\r'],
    ['\t4019', '\t0xFB3'], ['# Version:', '# Missing:'],
  ] as const) expect(() => inspectPilotSource(sample.replace(from, to))).toThrow()
  expect(() => inspectPilotSource(sample + '\n1\t1\tCOM_RC_IN_MODE\t3\t6')).toThrow()
  expect(() => inspectPilotSource(sample + '\n# Stack: PX4')).toThrow()
})

const power = [
  sample,
  '1\t1\tBAT1_SOURCE\t0\t6',
  '1\t1\tBAT1_V_CHANNEL\t-1\t6',
  '1\t1\tBAT1_N_CELLS\t4\t6',
  '1\t1\tBAT1_CAPACITY\t5000\t9',
  '1\t1\tBAT1_V_DIV\t18.18199920654297\t9',
  '1\t1\tBAT1_A_PER_V\t36.364\t9',
  '1\t1\tBAT_V_OFFS_CURR\t0\t9',
  '1\t1\tBAT1_I_OVERWRITE\t0\t9',
].join('\n')

test('PM02 comparison distinguishes saved REAL32 values, board defaults and absent evidence', () => {
  expect(inspectPilotSource(power).battery).toBeUndefined()
  expect(inspectPilotSource(power, true)).toMatchObject({
    concerns: [], battery: { cells: 4, capacityMah: 5000, calibrationVerified: false, powerPathVerified: false, usableEnergyVerified: false },
  })
  const board = power.replace('18.18199920654297', '18.1').replace('36.364', '36.367515152')
  expect(inspectPilotSource(board, true).concerns).toEqual(['review-BAT1_V_DIV', 'review-BAT1_A_PER_V'])
  expect(inspectPilotSource(sample, true).concerns).toHaveLength(8)
  const other = power.replace('1\t1\tBAT1_N_CELLS', '1\t100\tBAT1_N_CELLS')
  expect(inspectPilotSource(other, true)).toMatchObject({ concerns: ['missing-BAT1_N_CELLS'], battery: { cells: null } })
  const disabled = power.replace('SOURCE\t0', 'SOURCE\t-1').replace('CHANNEL\t-1', 'CHANNEL\t-2')
    .replace('CAPACITY\t5000', 'CAPACITY\t-1').replace('OVERWRITE\t0', 'OVERWRITE\t1.25')
  expect(inspectPilotSource(disabled, true).concerns)
    .toEqual(['review-BAT1_SOURCE', 'review-BAT1_V_CHANNEL', 'review-BAT1_CAPACITY', 'review-BAT1_I_OVERWRITE'])
  for (const bad of ['1e39\t9', '1e-99\t9', '1e-999\t9', '36\t6'])
    expect(() => inspectPilotSource(power.replace('36.364\t9', bad), true)).toThrow('BAT1_A_PER_V')
  for (const bad of ['1.5', '2147483648', '-2147483649'])
    expect(() => inspectPilotSource(power.replace('CHANNEL\t-1', 'CHANNEL\t' + bad), true)).toThrow('BAT1_V_CHANNEL')
})

test('offline CLI distinguishes an export match, keep-first and a malformed export', () => {
  const dir = mkdtempSync(join(tmpdir(), 'px4-source-'))
  const path = join(dir, 'test.params')
  function inspect(text: string, ...flags: string[]) {
    writeFileSync(path, text)
    return spawnSync(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', 'telemetry:inspect-px4', path, ...flags], { encoding: 'utf8', timeout: 30000 })
  }
  try {
    const match = inspect('\uFEFF' + sample)
    expect(match.status).toBe(0)
    const checked = inspect(power, '--pm02')
    expect(checked.status).toBe(0)
    expect(JSON.parse(checked.stdout)).toEqual(inspectPilotSource(power, true))
    expect(inspect(sample, '--pm02').status).toBe(2)
    expect(JSON.parse(match.stdout)).toEqual(inspectPilotSource('\uFEFF' + sample))
    const passive = inspect(sample.replace('SYS_USB_AUTO\t2', 'SYS_USB_AUTO\t1'))
    expect(passive.status).toBe(2)
    expect(JSON.parse(passive.stdout).concerns).toEqual(['usb-waits-for-host-bytes'])
    const review = inspect(sample.replace('MODE\t0', 'MODE\t3'))
    expect(review.status).toBe(2)
    expect(JSON.parse(review.stdout).source).toBe('keep-first')
    const invalid = inspect(sample + '\nmalformed')
    expect(invalid.status).toBe(1)
    expect(invalid.stdout).toBe('')
    expect(invalid.stderr).not.toContain('malformed')
  }
  finally { rmSync(dir, { recursive: true, force: true }) }
}, 100000)
