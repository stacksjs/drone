import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compareScouting, scoutingWorksheet } from '../../resources/functions/drone/agriculture/scouting'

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
  expect(result.errorBounds).toEqual({
    misses: { samples: 3, min: 1, max: 2 },
    falseAlarms: { samples: 2, min: 1, max: 1 },
  })
  expect(JSON.stringify(result)).not.toMatch(/plot-|visit-/)
})

test('worksheet error bounds match the extremes across every possible completion', () => {
  const blank = scoutingWorksheet(source).csv
  const complete = Array.from({ length: 64 }, (_, mask) => {
    let i = 0
    return compareScouting(source, blank.replaceAll(',unchecked', () => mask & (1 << i++) ? ',present' : ',absent'))
  })
  expect(compareScouting(source, blank).errorBounds).toEqual({
    misses: { samples: 3, min: Math.min(...complete.map(r => r.misses)), max: Math.max(...complete.map(r => r.misses)) },
    falseAlarms: { samples: 2, min: Math.min(...complete.map(r => r.falseAlarms)), max: Math.max(...complete.map(r => r.falseAlarms)) },
  })
  const unknown = source.replaceAll(',clear', ',unknown').replaceAll(',flagged', ',unknown')
  const result = compareScouting(unknown, scoutingWorksheet(unknown).csv)
  expect(result.errorBounds).toEqual({ misses: null, falseAlarms: null })
  expect(result.unknownCoverage).toBe(6)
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
  const cli = spawnSync(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', ...args], options)
  expect(buddy.status).toBe(0)
  expect(cli.status).toBe(0)
  expect(buddy.stdout).toBe(cli.stdout)
  expect(JSON.parse(cli.stdout)).toEqual(compareScouting(source, reference))
  const refused = spawnSync(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', 'farming:compare', survey, survey], options)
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

test('each task produces a sorted worksheet with no decision, location, visit or original order', () => {
  for (const task of ['animal-presence', 'irrigation-need', 'fence-damage', 'harvest-ready', 'pest'] as const) {
    const input = `scouting-v1,field,${task},visit-private\r\nsample,prediction\r\nz,unknown\r\na,clear\r\ng,flagged\r\n`
    const { csv, receipt } = scoutingWorksheet(input)
    expect(csv).toBe(`checks-v1,${createHash('sha256').update(input).digest('hex')}\nsample,reference\na,unchecked\ng,unchecked\nz,unchecked\n`)
    expect(receipt.samples).toBe(3)
    expect(receipt.worksheetSha256).toBe(createHash('sha256').update(csv).digest('hex'))
    expect(compareScouting(input, csv).unchecked).toBe(3)
    const returned = csv.replace('a,unchecked', 'a,present').replace('g,unchecked', 'g,absent')
    const result = compareScouting(input, returned)
    expect(result.task).toBe(task)
    expect(result.bothGroupsChecked).toBe(true)
    expect(result.misses).toBe(1)
    expect(result.falseAlarms).toBe(1)
    expect(result.unknown.unchecked).toBe(1)
    expect(() => compareScouting(input.replace('clear', 'flagged'), returned)).toThrow()
  }
})

test('a worksheet must fit the comparison byte and sample limits including unchecked answers', () => {
  const header = 'scouting-v1,benchmark,pest,visit\nsample,prediction\n'
  const rows = Array.from({ length: 10000 }, (_, i) => `sample-${i},clear\n`)
  const input = header + rows.join('')
  const { csv } = scoutingWorksheet(input)
  expect(compareScouting(input, csv).unchecked).toBe(10000)
  const expanded = input.replaceAll('sample-', 'sample-longer-')
  expect(expanded.length).toBeLessThan(262144)
  expect(() => scoutingWorksheet(expanded)).toThrow()
  expect(() => scoutingWorksheet(input + 'extra,clear\n')).toThrow()
  expect(() => scoutingWorksheet(source.replace('plot-01', 'plot-02'))).toThrow()
})

test('Buddy creates a private worksheet once and the CLI compares the returned ground labels', () => {
  const root = mkdtempSync(join(tmpdir(), 'ground-checks-'))
  const sheet = join(root, 'private.csv')
  const options = { encoding: 'utf8' as const, timeout: 30000 }
  const run = (input: string, output: string) => spawnSync('./buddy', ['farming:worksheet', input, output], options)
  try {
    const created = run(survey, sheet)
    expect(created.status).toBe(0)
    expect(JSON.parse(created.stdout)).toEqual(scoutingWorksheet(source).receipt)
    expect(statSync(sheet).mode & 0o077).toBe(0)
    const compare = () => spawnSync(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', 'farming:compare', survey, sheet], options)
    expect(compare().status).toBe(2)
    const completed = readFileSync(sheet, 'utf8').replace('plot-01,unchecked', 'plot-01,present').replace('plot-03,unchecked', 'plot-03,absent')
    writeFileSync(sheet, completed)
    const checked = compare()
    expect(checked.status).toBe(0)
    expect(JSON.parse(checked.stdout).comparable).toBe(2)
    const link = join(root, 'link.csv')
    symlinkSync(sheet, link)
    const unused = join(root, 'unused.csv')
    for (const [input, output] of [[survey, sheet], [survey, link], [link, unused], [checks, unused]] as const) {
      const refused = run(input, output)
      expect(refused.status).toBe(1)
      expect(refused.stdout).toBe('')
      expect(refused.stderr).not.toMatch(/private|plot-|visit-|\.csv/)
    }
    expect(readFileSync(sheet, 'utf8')).toBe(completed)
    expect(() => statSync(unused)).toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 90000)

test('pest comparison stratifies whole rosters without treating weed or injury observations as pest checks', () => {
  const detailed = readFileSync('examples/farming-pest-checks.csv', 'utf8')
  const result = compareScouting(source, detailed)
  if (!('byWeeds' in result)) throw new Error('Missing pest observations')
  expect(result.byWeeds.present.misses).toBe(1)
  expect(result.byWeeds.absent.falseAlarms).toBe(1)
  expect(result.byWeeds.unchecked.unknownCoverage).toBe(1)
  expect(result.byWeeds.unchecked.unchecked).toBe(1)
  expect(result.byDamage.present.unknown.present).toBe(1)
  expect(result.byDamage.absent.misses).toBe(1)
  expect(result.byDamage.unchecked.clear.absent).toBe(1)
  expect(JSON.stringify(result)).not.toContain('plot-')
  for (const bad of [
    detailed.replace('weeds,damage', 'damage,weeds'), detailed.replace('plot-04', 'plot-01'),
    detailed.replace('plot-04', 'plot-07'), detailed.replace('absent,present,unchecked', 'absent,present'),
    detailed.replace('absent,present,unchecked', 'absent,clear,unchecked'), detailed.replace('pest-checks-v2', 'checks-v1'),
    detailed.replace('present,present,absent', 'present,present,unknown'),
  ]) expect(() => compareScouting(source, bad)).toThrow()
})

test('ten thousand detailed checks fit without relaxing the survey or original worksheet limit', () => {
  const ids = Array.from({ length: 10000 }, (_, i) => 'sample-' + i)
  const survey = 'scouting-v1,benchmark,pest,large\nsample,prediction\n' + ids.map(id => id + ',clear\n').join('')
  const hash = createHash('sha256').update(survey).digest('hex')
  const checks = 'pest-checks-v2,' + hash + '\nsample,reference,weeds,damage\n'
    + ids.map(id => id + ',unchecked,unchecked,unchecked\n').join('')
  expect(checks.length).toBeGreaterThan(262144)
  expect(compareScouting(survey, checks).unchecked).toBe(10000)
  expect(() => compareScouting(survey, checks + 'one-more,unchecked,unchecked,unchecked\n')).toThrow()
  expect(() => compareScouting(survey, checks.padEnd(524289, ' '))).toThrow()
})

test('plant counts pool sampling effort and keep unknown coverage separate', () => {
  const csv = readFileSync('examples/farming-pest-counts.csv', 'utf8')
  const result = compareScouting(source, csv)
  if (!('counts' in result)) throw new Error('Missing count report')
  expect(result.version).toBe(3)
  expect(result.counts).toEqual({
    uncountedSites: 3,
    clear: { sites: 2, plants: 10, pests: 12, pestsPerPlant: 1.2 },
    flagged: { sites: 0, plants: 0, pests: 0, pestsPerPlant: null },
    unknown: { sites: 1, plants: 4, pests: 3, pestsPerPlant: 0.75 },
  })
  expect(result.misses).toBe(1)
  expect(JSON.stringify(result)).not.toContain('plot-')
  for (const value of ['0,2', ',2', '2,', '2,0', '02,3', '1,01', '-2,1', '2,1.5', '2,1e2', '100000,2', '2,1000000'])
    expect(() => compareScouting(source, csv.replace(',2,12', ',' + value))).toThrow()
  for (const bad of [csv.replace(',8,0', ',8,1'), csv.replace('unchecked,,', 'unchecked,2,0'),
    csv.replace('plants,pests', 'pests,plants'), csv.replace('pest-counts-v3', 'pest-checks-v2')])
    expect(() => compareScouting(source, bad)).toThrow()
})

test('tiller effort includes zero counts and never becomes a whole-plant estimate', () => {
  const csv = readFileSync('examples/farming-pest-counts.csv', 'utf8')
    .replace('pest-counts-v3', 'pest-tillers-v4').replace('plants,pests', 'tillers,pests')
  const result = compareScouting(source, csv)
  expect(result).toMatchObject({ version: 4, counts: {
    uncountedSites: 3,
    clear: { sites: 2, tillers: 10, pests: 12, pestsPerTiller: 1.2 },
    flagged: { sites: 0, tillers: 0, pests: 0, pestsPerTiller: null },
    unknown: { sites: 1, tillers: 4, pests: 3, pestsPerTiller: 0.75 },
  } })
  expect(JSON.stringify(result)).not.toMatch(/plant/i)
  for (const bad of [csv.replace('pest-tillers-v4', 'pest-counts-v3'), csv.replace('tillers,pests', 'plants,pests'),
    csv.replace(',2,12', ',2,12,plants'), csv.replace(',8,0', ',0,0'), csv.replace(',2,12', ',2,0')])
    expect(() => compareScouting(source, bad)).toThrow()
})

test('saved draw plan binds the roster and isolates unassessed groups from extra answers', () => {
  const { csv, receipt } = scoutingWorksheet(source, '1,3')
  expect(csv).toEqual(scoutingWorksheet(source).csv)
  const plan = JSON.stringify(receipt) + '\n'
  expect(plan).not.toMatch(/plot-|present|flagged|clear|visit-/)
  const result = compareScouting(source, reference, plan)
  expect(result.bothGroupsChecked).toBe(true)
  expect(result.draw).toMatchObject({
    walkNumber: '1', size: 3, extra: 3,
    totals: { samples: 3, misses: 1, bothGroupsChecked: false, unknownCoverage: 1, unchecked: 1,
      errorBounds: { falseAlarms: null } },
  })
  expect(JSON.stringify(result)).not.toMatch(/plot-|visit-/)
  for (const bad of ['1,0', '0,1', '1,7', '01,2', '2,2,2', '', '2.1,3'])
    expect(() => scoutingWorksheet(source, bad)).toThrow()
  for (const wrong of [plan.replace('"1"', '"2"'), plan.replace('"size":3', '"size":4'),
    plan.replace(receipt.worksheetSha256, 'a'.repeat(64)), '{}', JSON.stringify(scoutingWorksheet(source).receipt)])
    expect(() => compareScouting(source, reference, wrong)).toThrow()
  const changed = source.replace('visit-01', 'visit-02')
  expect(() => compareScouting(changed, scoutingWorksheet(changed).csv, plan)).toThrow()
})

test('CLI draw requires completed group coverage and rejects invalid plans without publishing a sheet', () => {
  const root = mkdtempSync(join(tmpdir(), 'short-walk-'))
  const run = (...args: string[]) => spawnSync(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', ...args], {
    encoding: 'utf8', timeout: 30000,
  })
  try {
    const plan = join(root, 'plan.json')
    const compare = () => run('farming:compare', survey, checks, '--draw-plan', plan)
    for (const [draw, status] of [['6,2', 0], ['6,3', 2], ['1,3', 2]] as const) {
      const sheet = join(root, draw + '.csv')
      const issued = run('farming:worksheet', survey, sheet, '--draw', draw)
      expect(issued.status).toBe(0)
      expect(readFileSync(sheet, 'utf8')).toBe(scoutingWorksheet(source).csv)
      writeFileSync(plan, issued.stdout)
      const result = compare()
      expect(result.status).toBe(status)
      expect(JSON.parse(result.stdout)).toEqual(compareScouting(source, reference, issued.stdout))
    }
    writeFileSync(plan, 'x'.repeat(1025))
    expect(compare().status).toBe(1)
    const refused = run('farming:worksheet', survey, join(root, 'invalid.csv'), '--draw', '1,7')
    expect(refused.status).toBe(1)
    expect(() => statSync(join(root, 'invalid.csv'))).toThrow()
  }
  finally { rmSync(root, { force: true, recursive: true }) }
}, 60000)
