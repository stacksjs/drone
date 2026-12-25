import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { inspectInstalledMass, massSheetLimit } from '../../resources/functions/drone/payloads/installed-mass'

const file = 'tests/fixtures/installed-mass.csv'
const csv = readFileSync(file, 'utf8')
const sheet = 'installed-mass-v1,bench\nconfiguration,readingMg,errorBoundMg\nbefore,100,2\nmodule,10,2\n'

test('repeated readings bound the unexplained installed mass without claiming a payload allowance', () => {
  expect(inspectInstalledMass(csv)).toMatchObject({
    source: 'synthetic', samples: { installed: 2 }, increase: { minMg: 159000, maxMg: 162000 },
    residual: { minMg: 7500, maxMg: 11500 }, common: null, concerns: ['increase-exceeds-module'],
    measurementsVerified: false, loadedEnduranceVerified: false, payloadLimitVerified: false, physicalFlightEnabled: false,
  })
  const low = inspectInstalledMass(sheet + 'installed,104,1')
  expect(low.concerns).toEqual(['increase-below-module'])
  expect(low.residual?.maxMg).toBe(-1)
  expect(inspectInstalledMass(sheet + 'installed,101,2').concerns).toContain('positive-increase-unconfirmed')
})

test('common interval agrees with every feasible integer combination, including touching bounds', () => {
  for (let center = 102; center <= 118; center++) {
    const possible = new Set<number>()
    for (let base = 98; base <= 102; base++)
      for (let added = 8; added <= 12; added++)
        if (Math.abs(base + added - center) <= 1) possible.add(added)
    const report = inspectInstalledMass((sheet + 'installed,' + center + ',1\n').replaceAll('\n', '\r\n'))
    expect(report.source).toBe('declared-bench')
    expect(report.common).toEqual(possible.size ? { minMg: Math.min(...possible), maxMg: Math.max(...possible) } : null)
    expect(report.concerns.length === 0).toBe(possible.size > 0)
  }
})

test('contradictory repeats cannot be erased by later agreement or reordering', () => {
  for (const readings of [[110, 113, 110], [110, 110, 113], [113, 110, 110]]) {
    const report = inspectInstalledMass(sheet + readings.map(n => 'installed,' + n + ',1').join('\n'))
    expect(report).toMatchObject({ concerns: ['installed-readings-disagree'], increase: null, residual: null, common: null })
  }
})

test('reject incomplete, ambiguous and oversized mass records', () => {
  for (const bad of [sheet, csv + '\n', csv + 'installed,1,1\n', csv.replace('before', 'after'), csv.replace('module', 'before'),
    csv.replace('synthetic', 'verified'), csv.replace('readingMg', 'readingG'), '\uFEFF' + csv, 'a'.repeat(massSheetLimit + 1),
    sheet + 'installed,110,1\n'.repeat(95), ...['0', '01', '-1', '1.2', '1e4', '1000000000', ' 1'].map(n => sheet + 'installed,110,' + n)])
    expect(() => inspectInstalledMass(bad)).toThrow()
})

test('standalone command reports a discrepancy separately from unreadable input', () => {
  const run = (name: string) => spawnSync(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', 'payloads:inspect-mass', name],
    { encoding: 'utf8', timeout: 30000 })
  const result = run(file)
  expect(result.status).toBe(2)
  expect(JSON.parse(result.stdout)).toEqual(inspectInstalledMass(csv))
  const missing = run('private-mass-sheet.csv')
  expect(missing.status).toBe(1)
  expect(missing.stdout).toBe('')
  expect(missing.stderr.trim()).toBe('Cannot inspect installed mass worksheet')
}, 70000)
