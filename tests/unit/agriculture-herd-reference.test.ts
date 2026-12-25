import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { analyzeHerd, herdDigest } from '../../resources/functions/drone/agriculture/herd'
import { compareHerdReference, herdMapMatches } from '../../resources/functions/drone/agriculture/herd-reference'

const read = (name: string) => readFileSync('examples/herd/' + name + '.json', 'utf8')
const block = read('block'), patrol = read('complete'), now = 1796631300000
const { report } = analyzeHerd(block, patrol, now)
const ref = JSON.parse(read('reference'))
const check = (patch: object = {}) => compareHerdReference(report, JSON.stringify({ ...ref, ...patch }))

test('equal counts conceal a missed reference point and a false alarm', () => {
  expect(report.differenceFromExpected).toBe(0)
  const audit = check()
  expect(audit.scores).toEqual({ matched: 4, falsePositives: 1, missed: 1, precision: 0.8, recall: 0.8 })
  expect(audit.checks?.[4]).toMatchObject({ label: 5, result: 'false-positive', pointId: null })
  expect(audit.missedPoints).toEqual(['point-e'])
  expect(audit.boundMm).toBe(168)
  expect(audit.spanMs).toBe(14)
  expect(audit.independenceAuthenticated).toBe(false)
  expect(audit.followUpSeconds).toBe(420)
  expect(check({ headCount: 0, points: [] }).scores).toMatchObject({ falsePositives: 5, recall: null, precision: 0 })
})

test('map intervals include the exact tolerance boundary and never publish a doubtful pair', () => {
  const points = structuredClone(ref.points)
  const first = report.groups[0]!
  points[0] = { ...points[0], eastMm: first.eastMm + 582, northMm: first.northMm }
  const exact = herdMapMatches(check({ points }))
  expect(exact.get(points[0].pointId)).toEqual({ label: 1, distanceMm: 582, minDistanceMm: 414, maxDistanceMm: 750 })
  points[0].northMm++
  const outside = check({ points })
  expect(outside.status).toBe('ambiguous')
  expect(herdMapMatches(outside).size).toBe(0)
  points[0].eastMm--
  const inside = herdMapMatches(check({ points }))
  expect(inside.get(points[0].pointId)).toMatchObject({ minDistanceMm: 413, maxDistanceMm: 750 })
})

test('obscured ground, stale comparisons, and uncertainty do not yield scores', () => {
  for (const [patch, status] of [
    [{ fullBlock: false }, 'partial-reference'],
    [{ observedAtMs: ref.observedAtMs - 500 }, 'time-skew'],
    [{ positionBoundMm: 800 }, 'position-uncertainty'],
    [{ toleranceMm: 217 }, 'ambiguous'],
  ] as const) expect(check(patch)).toMatchObject({ status, scores: null })
  expect(check({ toleranceMm: 218 }).status).toBe('compared')
  const partial = analyzeHerd(block, read('occluded'), now).report
  const audit = compareHerdReference(partial, JSON.stringify({ ...ref, visitSha256: partial.visitSha256 }))
  expect(audit).toMatchObject({ status: 'partial-screen', scores: null, checks: null, missedPoints: null })
})

test('competing references and competing groups never receive an arbitrary match', () => {
  const points = structuredClone(ref.points)
  points[4] = { ...points[0], pointId: 'nearby', eastMm: points[0].eastMm + 150 }
  expect(check({ points }).checks?.[0]?.result).toBe('ambiguous')
  expect(check({ points }).scores).toBeNull()
  const between = { pointId: 'between', eastMm: 500008750, northMm: 4099994250 }
  const comparison = check({ headCount: 1, points: [between], toleranceMm: 1500 })
  expect(comparison.checks?.filter(c => c.result === 'ambiguous')).toHaveLength(2)
  expect(comparison.scores).toBeNull()
})

test('rejects mixed visits, invalid observer declarations, duplicate and out-of-block references', () => {
  for (const patch of [{ visitSha256: herdDigest(patrol + ' ') }, { blockSha256: herdDigest(block + ' ') },
    { independent: false }, { observedAtMs: now }, { headCount: 4 }, { followUpSeconds: -1 }, { unexpected: true },
    { headCount: 2, points: [ref.points[0], { ...ref.points[1], pointId: ref.points[0].pointId }] },
    { headCount: 2, points: [ref.points[0], { ...ref.points[0], pointId: 'other' }] },
    { headCount: 1, points: [{ ...ref.points[0], eastMm: 500016000 }] }])
    expect(() => check(patch)).toThrow()
})

test('native herd review exports bound reference files and refuses incomplete scoring', () => {
  const root = mkdtempSync(join(tmpdir(), 'herd-reference-'))
  try {
    const run = (patch: object, name: string) => {
      const reference = join(root, 'ref.json')
      writeFileSync(reference, JSON.stringify({ ...ref, ...patch }))
      return spawnSync('./buddy', ['farming:herd', 'examples/herd/block.json', 'examples/herd/complete.json', String(now),
        join(root, name), '--reference', reference], { encoding: 'utf8', timeout: 60000 })
    }
    const result = run({}, 'complete')
    expect(result.status).toBe(0)
    const folder = join(root, 'complete')
    const load = (name: string) => readFileSync(join(folder, name))
    expect(herdDigest(load('manifest.json'))).toBe(JSON.parse(result.stdout).manifestSha256)
    for (const entry of JSON.parse(load('manifest.json').toString()).files)
      expect(herdDigest(load(entry.path))).toBe(entry.sha256)
    const map = JSON.parse(load('reference.geojson').toString())
    expect(map.features[4].properties).toMatchObject({ status: 'missed', pointId: 'point-e', label: null })
    expect(map.features[0].properties).toMatchObject({ status: 'matched', label: 1 })
    const partial = run({ fullBlock: false }, 'partial')
    expect(partial.status).toBe(2)
    expect(JSON.parse(partial.stdout).comparison.scores).toBeNull()
    expect(run({ independent: false }, 'invalid').status).toBe(1)
    expect(existsSync(join(root, 'invalid'))).toBe(false)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 190000)
