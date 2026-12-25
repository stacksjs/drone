import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { analyzeHerd } from '../../resources/functions/drone/agriculture/herd'

const dir = 'examples/herd/'
const read = (name: string) => readFileSync(dir + name + '.json', 'utf8')
const plan = read('block'), complete = read('complete'), partial = read('occluded')
const now = 1796631300000
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
function examine(v = JSON.parse(complete), block = plan, time = now) {
  v.blockSha256 = sha(block)
  for (const c of v.captures) {
    const digest = sha(Buffer.from(c.data, 'base64'))
    c.sha256 = sha(JSON.stringify([v.blockSha256, v.visitId, c.tileId, c.captureId, c.calibrationId, c.alignmentId,
      c.capturedAtMs, c.clockBoundMs, c.errorCk, c.positionBoundMm, digest]))
  }
  return analyzeHerd(block, JSON.stringify(v), time).report
}

test('two 20 by 20 tiles cover 640 cells including 160 overlaps and five independent components', () => {
  const { report } = analyzeHerd(plan, complete, now)
  expect(report.status).toBe('screened')
  expect(report.overlapCells).toBe(160)
  expect(report.candidateCount).toBe(5)
  expect(report.grid.filter(cell => cell === 2)).toHaveLength(30)
  expect(report.groups.map(g => g.pixels)).toEqual([6, 6, 6, 6, 6])
  expect(report.groups[2]!.captureIds).toEqual(['complete-east', 'complete-west'])
  expect(report.groups[2]!.eastMm).toBe(500007750)
  expect(report.groups[2]!.northMm).toBe(4099994500)
  expect(report.groups.map(g => g.isolationReview)).toEqual([true, true, false, false, false])
  expect(report.differenceFromExpected).toBe(0)
  expect(report.physicalAnimalVerified).toBe(false)
  expect(report.identityAuthenticated).toBe(false)
  const reverse = JSON.parse(complete)
  reverse.captures.reverse()
  expect(examine(reverse).groups).toEqual(report.groups)
  expect(examine(undefined, plan.replace('Head": 5', 'Head": 7')).differenceFromExpected).toBe(-2)
})

test('a merged pair and a cut-off patch stay unresolved, no absence inference from empty or partial coverage', () => {
  const { report } = analyzeHerd(plan, partial, now)
  expect(report.unseenCells).toBe(18)
  expect(report.groups.map(g => [g.pixels, g.reason])).toEqual([[6, null], [6, null], [13, 'cluster'], [3, 'edge-or-occlusion']])
  expect(report.differenceFromExpected).toBeNull()
  const v = JSON.parse(complete)
  v.captures.pop()
  expect(examine(v).missing).toEqual(['east'])
  expect(examine(v).unseenCells).toBe(240)
  expect(examine(v).differenceFromExpected).toBeNull()
  v.captures = []
  expect(examine(v).unseenCells).toBe(640)
  expect(examine(v).differenceFromExpected).toBeNull()
})

test('reject ambiguity at the clock, motion, registration and herd validity boundaries', () => {
  const v = JSON.parse(complete)
  expect(examine(v, plan, 1796631320000).captures[0]!.reason).toBe('stale')
  expect(examine(v, plan, 1796631200011).captures[1]!.reason).toBe('future')
  expect(examine(v, plan.replace('1796700000000', String(now - 1))).differenceFromExpected).toBeNull()
  expect(examine(v, plan.replace('1796600000000', '1796631200000')).currentHerd).toBe(false)
  v.captures[0].positionBoundMm = 250
  expect(examine(v).captures[0]!.reason).toBe('registration')
  v.captures[0].positionBoundMm = 222
  expect(examine(v).rejection).toBe('motion')
  expect(examine(v).unseenCells).toBe(640)
  v.captures[0].positionBoundMm = 221
  expect(examine(v).rejection).toBeNull()
  v.captures[1].capturedAtMs += 90
  expect(examine(v).rejection).toBe('skew')
  expect(examine(v).differenceFromExpected).toBeNull()
})

test('one contradictory or borderline pixel stays uncertain regardless of capture order', () => {
  const v = JSON.parse(complete)
  const raw = Buffer.from(v.captures[0].data, 'base64')
  raw.writeUInt16LE(29000, 2 * (10 * 20 + 15))
  raw.writeUInt16LE(30220, 2 * (5 * 20 + 7))
  v.captures[0].data = raw.toString('base64')
  const result = examine(v)
  expect(result.uncertainCells).toBe(2)
  expect(result.grid[10 * 32 + 15]).toBe(3)
  expect(result.grid[5 * 32 + 7]).toBe(4)
  expect(result.differenceFromExpected).toBeNull()
  v.captures.reverse()
  expect(examine(v).grid).toEqual(result.grid)
})

test('tile, timestamp, revision, calibration and byte mutations cannot inherit evidence', () => {
  for (const source of [
    complete.replace('"west"', '"east"'), complete.replace('complete-west', 'complete-east'),
    complete.replace('1796631200000', '1796631200001'), complete.replace('cal-01', 'cal-02'),
    complete.replace('data": "', 'data": "AAAA'), complete.replace('align-west', 'align-east'),
  ]) expect(() => analyzeHerd(plan, source, now)).toThrow()
  expect(() => analyzeHerd(plan.replace('rev-17', 'rev-18'), complete, now)).toThrow()
  const v = JSON.parse(complete)
  const data = Buffer.from(v.captures[0].data, 'base64')
  data[800] = 2
  v.captures[0].data = data.toString('base64')
  expect(() => examine(v)).toThrow()
  for (const bad of [plan.replace('32611', '4326'), plan.replace('width": 32', 'width": 31'), plan.replace('minCells": 3', 'minCells": 9')])
    expect(() => examine(undefined, bad)).toThrow()
})

test('independent pairwise connectivity and neighbourhood checks on 60 seeded fields', () => {
  let state = 81
  const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296
  const distance = (a: number, b: number) => Math.max(Math.abs(a % 32 - b % 32), Math.abs(Math.floor(a / 32) - Math.floor(b / 32)))
  for (let trial = 0; trial < 60; trial++) {
    const hot = new Set<number>()
    for (let n = 0; n < 16; n++) {
      const first = Math.floor(random() * 638)
      for (let j = 0; j < 3; j++) hot.add(first + j)
    }
    const v = JSON.parse(complete)
    for (const [tile, c] of v.captures.entries()) {
      const data = Buffer.from(c.data, 'base64')
      for (let n = 0; n < 400; n++) data.writeUInt16LE(hot.has(32 * Math.floor(n / 20) + n % 20 + tile * 12) ? 31000 : 29000 + n % 3, 2 * n)
      c.data = data.toString('base64')
    }
    // Merge sets by exhaustive distance comparisons, independent of the raster traversal.
    const groups: number[][] = []
    for (const i of [...hot].sort((a, b) => a - b)) {
      const next = [i]
      for (let j = groups.length - 1; j >= 0; j--) {
        if (groups[j]!.some(k => distance(k, i) <= 1)) next.push(...groups.splice(j, 1)[0]!)
      }
      groups.push(next)
    }
    groups.sort((a, b) => Math.min(...a) - Math.min(...b))
    const expected = groups.map(group => {
      const xs = group.map(n => n % 32), ys = group.map(n => Math.floor(n / 32))
      const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys)
      const valid = left > 0 && right < 31 && top > 0 && bottom < 19 && group.length >= 3 && group.length <= 8
      const isolated = valid && left >= 4 && right <= 27 && top >= 4 && bottom <= 15 && ![...hot].some(n =>
        !group.includes(n) && n % 32 >= left - 4 && n % 32 <= right + 4 && Math.floor(n / 32) >= top - 4 && Math.floor(n / 32) <= bottom + 4)
      return [group.length, valid, isolated]
    })
    expect(examine(v).groups.map(g => [g.pixels, !g.reason, g.isolationReview])).toEqual(expected)
  }
})

test('Buddy preserves a private reproducible bundle and refuses invalid or existing destinations', () => {
  const root = mkdtempSync(join(tmpdir(), 'pasture-')), output = join(root, 'assessment'), bad = join(root, 'private.json')
  try {
    writeFileSync(bad, partial.replace('align-west', 'other'))
    const run = (path: string) => spawnSync('./buddy', ['farming:herd', dir + 'block.json', path, String(now), output], { encoding: 'utf8' })
    const rejected = run(bad)
    expect(rejected.status).toBe(1)
    expect(rejected.stderr).not.toContain(root)
    expect(existsSync(output)).toBe(false)
    const result = run(dir + 'occluded.json')
    expect(result.status).toBe(2)
    expect(statSync(output).mode & 0o777).toBe(0o700)
    expect(result.stdout).not.toContain('north-pasture')
    const file = (name: string) => readFileSync(join(output, name), 'utf8')
    expect(sha(file('manifest.json'))).toBe(JSON.parse(result.stdout).manifestSha256)
    expect(file('patrol.json')).toBe(partial)
    expect(file('inspection.svg')).toContain('Comparison withheld')
    expect(run(dir + 'complete.json').status).toBe(1)
    expect(file('patrol.json')).toBe(partial)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)

test('a flat sensor or a fully masked image cannot report an empty block', () => {
  for (const mode of ['flat', 'masked']) {
    const v = JSON.parse(complete)
    for (const frame of v.captures) {
      const data = Buffer.from(frame.data, 'base64')
      if (mode === 'masked') data.fill(0, 800)
      else for (let i = 0; i < 800; i += 2) data.writeUInt16LE(29200, i)
      frame.data = data.toString('base64')
    }
    const result = examine(v)
    expect(result.captures.every(c => c.reason === mode)).toBe(true)
    expect(result.unseenCells).toBe(640)
    expect(result.differenceFromExpected).toBeNull()
  }
})
