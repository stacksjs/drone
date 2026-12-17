import { spawnSync } from 'node:child_process'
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
  expect(report.sha256).not.toBe(inspectPilotSource(sample + '\r\n').sha256)
  expect(JSON.stringify(report)).not.toContain('1234567')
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

test('offline CLI distinguishes an export match, keep-first and a malformed export', () => {
  const dir = mkdtempSync(join(tmpdir(), 'px4-source-'))
  const path = join(dir, 'test.params')
  function inspect(text: string) {
    writeFileSync(path, text)
    return spawnSync(process.execPath, ['--no-install', 'bin/drone.ts', 'telemetry:inspect-px4', path], { encoding: 'utf8', timeout: 30000 })
  }
  try {
    const match = inspect('\uFEFF' + sample)
    expect(match.status).toBe(0)
    expect(JSON.parse(match.stdout)).toEqual(inspectPilotSource('\uFEFF' + sample))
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
