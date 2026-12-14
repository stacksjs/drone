import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { analyzeHerd, herdDigest } from '../../resources/functions/drone/agriculture/herd'
import { writeHerdReview } from '../../resources/functions/drone/agriculture/herd-export'
import { herdHistory } from '../../resources/functions/drone/agriculture/herd-history'

const read = (name: string) => readFileSync('examples/herd/' + name + '.json', 'utf8')
const block = read('block'), current = read('complete'), sequence = read('history'), now = 1796631300000
const latest = analyzeHerd(block, current, now).report
const fresh = () => JSON.parse(sequence)
function run(history: unknown) { return herdHistory(block, latest, JSON.stringify(history)) }

test('three registered snapshots retain five distinct source-linked tracks with no extra count for overlap', () => {
  const result = run(fresh())
  expect(result.complete).toBe(true)
  expect(result.continued).toBe(5)
  expect(result.persistentIsolationReviews).toBe(2)
  const first = result.initial!.observations
  expect(new Set(first.map(o => o.trackId)).size).toBe(5)
  expect(first[0]!.eastMm).toBe(500003250)
  for (const step of result.transitions) {
    expect(step.elapsedMs).toBe(154)
    expect(step.reachMm).toBe(388)
    expect(step.observations.map(o => o.trackId)).toEqual(first.map(o => o.trackId))
    expect(step.observations[0]!.eastMm).toBe(500003750)
    expect(step.observations[2]!.captureIds).toHaveLength(2)
    expect(step.observations.every(o => o.possibleParents === 1)).toBe(true)
  }
  expect(result.identityAuthenticated).toBe(false)
})

test('close competing signatures never inherit a previous ID and withhold the expected comparison', async () => {
  const history = fresh()
  history.previous.pop()
  history.maxGapMs = 300
  const step = run(history).transitions[0]!
  expect(step.reachMm).toBe(668)
  expect(step.continued).toBe(3)
  expect(step.discontinued.map(o => o.label)).toEqual([3, 4])
  expect(step.observations[2]).toMatchObject({ association: 'ambiguous', previousLabel: null, possibleParents: 2 })
  expect(step.observations[3]!.trackId).not.toBe(step.discontinued[1]!.trackId)
  const root = mkdtempSync(join(tmpdir(), 'herd-review-'))
  try {
    const out = join(root, 'result')
    const receipt = await writeHerdReview(out, block, current, now, JSON.stringify(history))
    expect(receipt.status).toBe('partial')
    expect(receipt.differenceFromExpected).toBeNull()
    const file = (name: string) => readFileSync(join(out, name), 'utf8')
    expect(file('inspection.svg')).toContain('Comparison withheld')
    expect(JSON.parse(file('report.json')).differenceFromExpected).toBeNull()
    const locations = JSON.parse(file('locations.geojson'))
    expect(locations.features[2].properties.association).toBe('ambiguous')
    for (const point of locations.features) expect(latest.grid[point.properties.inspectionCell]).toBe(2)
    expect(locations.features[0].geometry.coordinates).toEqual([-116.999957828, 37.046197686])
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('chronology, gaps, occlusion and stale images break continuity even when the same patches return', () => {
  const gap = fresh()
  gap.maxGapMs = 153
  expect(run(gap).transitions.map(s => s.reason)).toEqual(['gap', 'gap'])
  expect(run(gap).continued).toBe(0)
  const reversed = fresh()
  reversed.previous.reverse()
  expect(run(reversed).transitions[0]!.reason).toBe('time-overlap')
  const partial = fresh()
  partial.previous[1].captures.pop()
  const result = run(partial)
  expect(result.transitions.map(s => s.reason)).toEqual(['incomplete', 'incomplete'])
  expect(result.continued).toBe(0)
  expect(result.transitions[1]!.observations[0]!.trackId).not.toBe(result.initial!.observations[0]!.trackId)
  const stale = analyzeHerd(block, current, now + 30000).report
  expect(herdHistory(block, stale, sequence).continued).toBe(0)
})

test('reject unrelated current bytes, repeated visits, and rehashed frame replay with renamed captures', () => {
  expect(() => run({ ...fresh(), currentSha256: '0'.repeat(64) })).toThrow()
  const duplicate = fresh()
  duplicate.previous.push(duplicate.previous[0])
  expect(() => run(duplicate)).toThrow()
  const replay = fresh()
  const old = replay.previous[0], c = old.captures[0]
  c.data = JSON.parse(current).captures[0].data
  c.sha256 = herdDigest(JSON.stringify([old.blockSha256, old.visitId, c.tileId, c.captureId, c.calibrationId,
    c.alignmentId, c.capturedAtMs, c.clockBoundMs, c.errorCk, c.positionBoundMm, herdDigest(Buffer.from(c.data, 'base64'))]))
  expect(() => analyzeHerd(block, JSON.stringify(old), now)).not.toThrow()
  expect(() => run(replay)).toThrow()
})
