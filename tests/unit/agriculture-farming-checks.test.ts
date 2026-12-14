import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compareScouting } from '../../resources/functions/drone/agriculture/scouting'

const survey = 'examples/farming-scouting.csv'
const checks = 'examples/farming-checks.csv'
const source = readFileSync(survey, 'utf8')
const reference = readFileSync(checks, 'utf8')

test('scouting joins by sample, separates coverage gaps from misses and keeps the report anonymous', () => {
  const result = compareScouting(source, reference)
  expect(result.source).toBe('synthetic')
  expect(result.task).toBe('pest')
  expect(result.samples).toBe(6)
  expect(result.flagged).toEqual({ present: 1, absent: 1, unchecked: 0 })
  expect(result.clear).toEqual({ present: 1, absent: 1, unchecked: 1 })
  expect(result.unknown).toEqual({ present: 1, absent: 0, unchecked: 0 })
  expect(result.comparable).toBe(4)
  expect(result.misses).toBe(1)
  expect(result.falseAlarms).toBe(1)
  expect(result.unchecked).toBe(1)
  expect(result.unknownCoverage).toBe(1)
  expect(JSON.stringify(result)).not.toMatch(/plot-|visit-/)
})

test('refuse changed survey bytes, duplicate, missing, unmatched, or malformed rows', () => {
  expect(() => compareScouting(source.replace('visit-01', 'visit-02'), reference)).toThrow()
  for (const bad of [
    reference.replace('plot-01', 'plot-02'),
    reference.replace('plot-01', 'plot-99'),
    reference.replace('plot-01,present\n', ''),
    reference.replace('unchecked', 'absent,private'),
    reference.replace('absent', 'clear'),
    reference.replace('sample,reference', 'sample,prediction'),
  ]) expect(() => compareScouting(source, bad)).toThrow()
})

test('a survey without checked negatives cannot establish how many unflagged sites were missed', () => {
  const text = source.replaceAll(',clear', ',unknown')
  const digest = createHash('sha256').update(text).digest('hex')
  const result = compareScouting(text, reference.replace(/[a-f0-9]{64}/, digest))
  expect(result.bothGroupsChecked).toBe(false)
  expect(result.comparable).toBe(2)
  expect(result.unknownCoverage).toBe(4)
})

test('Buddy and the standalone app agree and refuse a mismatched ground file without leaking data', () => {
  const args = ['farming:compare', survey, checks]
  const options = { encoding: 'utf8' as const, timeout: 30000 }
  const buddy = spawnSync('./buddy', args, options)
  const cli = spawnSync(process.execPath, ['--no-install', 'bin/drone.ts', ...args], options)
  expect(buddy.status).toBe(0)
  expect(cli.status).toBe(0)
  expect(buddy.stdout).toBe(cli.stdout)
  expect(JSON.parse(cli.stdout)).toEqual(compareScouting(source, reference))
  const refused = spawnSync(process.execPath, ['--no-install', 'bin/drone.ts', 'farming:compare', survey, survey], options)
  expect(refused.status).toBe(1)
  expect(refused.stdout).toBe('')
  expect(refused.stderr).not.toMatch(/plot-|visit-|\.csv/)
}, 90000)

test('each task preserves its declared evidence class and a gap may also be unchecked', () => {
  for (const task of ['animal-presence', 'irrigation-need', 'fence-damage', 'harvest-ready', 'pest'] as const) {
    const text = source.replace('synthetic,pest', `benchmark,${task}`).replaceAll('\n', '\r\n')
    const hash = createHash('sha256').update(text).digest('hex')
    const result = compareScouting(text, reference.replace(/[a-f0-9]{64}/, hash).replace('plot-05,present', 'plot-05,unchecked'))
    expect(result.source).toBe('benchmark')
    expect(result.task).toBe(task)
    expect(result.unknown.unchecked).toBe(1)
    expect(result.unchecked).toBe(2)
    expect(result.comparable).toBe(4)
    expect(result.bothGroupsChecked).toBe(true)
  }
})

test('even a matching digest cannot admit invalid scouting data', () => {
  for (const bad of [
    source.replace('plot-02', 'plot-01'),
    source.replace('pest', 'spray'),
    source.replace('synthetic', 'verified'),
    source.replace('clear', 'probably'),
    source.replace('plot-01', 'name,location'),
    source.repeat(2000),
  ]) {
    const hash = createHash('sha256').update(bad).digest('hex')
    expect(() => compareScouting(bad, reference.replace(/[a-f0-9]{64}/, hash))).toThrow()
  }
})

test('checking only flagged plots returns an incomplete comparison through Buddy', () => {
  const directory = mkdtempSync(join(tmpdir(), 'scouting-checks-'))
  try {
    const path = join(directory, 'private.csv')
    writeFileSync(path, reference.replace('plot-02,present', 'plot-02,unchecked').replace('plot-03,absent', 'plot-03,unchecked').replace('plot-05,present', 'plot-05,unchecked'))
    const result = spawnSync('./buddy', ['farming:compare', survey, path], { encoding: 'utf8', timeout: 30000 })
    expect(result.status).toBe(2)
    expect(JSON.parse(result.stdout)).toMatchObject({ comparable: 2, unchecked: 4, bothGroupsChecked: false })
  }
  finally { rmSync(directory, { recursive: true, force: true }) }
}, 35000)
