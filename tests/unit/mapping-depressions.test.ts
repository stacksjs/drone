import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { terrainDepressions } from '../../resources/functions/drone/mapping/depressions'

type Rows = (number | null)[][]
function terrain(rows: Rows) {
  return terrainDepressions({
    kind: 'cell-grid', interpretation: 'piecewise-constant-cell-elevation', rowOrder: 'north-to-south',
    width: rows[0]!.length, height: rows.length, westM: 0, southM: 0, cellSizeM: 2, rows,
  })
}

// Separate oracle: enumerate water levels and search every reachable path
// below each level. Diagonal contact alone cannot connect two cells.
function spill(rows: Rows, x: number, y: number, open: boolean) {
  const levels = [...new Set(rows.flat().filter((z): z is number => z !== null))].sort((a, b) => a - b)
  for (const level of levels) {
    const visited = new Set<string>()
    function reachesOutlet(i: number, j: number): boolean {
      const key = i + ',' + j
      const height = rows[j]?.[i]
      if (height === undefined) return true
      if (height === null) return open
      if (height > level || visited.has(key)) return false
      visited.add(key)
      return reachesOutlet(i - 1, j) || reachesOutlet(i + 1, j) || reachesOutlet(i, j - 1) || reachesOutlet(i, j + 1)
    }
    if (reachesOutlet(x, y)) return level
  }
  return Infinity
}

test('two spill bounds match exhaustive elevation and path searches across irregular surfaces', () => {
  let state = 711
  function sample() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % 7 === 0 ? null : state % 9 - 4
  }
  for (let i = 0; i < 150; i++) {
    const rows = Array.from({ length: 3 + i % 5 }, () => Array.from({ length: 3 + i % 4 }, sample))
    const expected = rows.map((row, y) => row.map((z, x) => {
      if (z === null) return null
      const upper = spill(rows, x, y, false)
      return Number.isFinite(upper) && upper === spill(rows, x, y, true) ? upper - z : 'unresolved'
    }))
    expect(terrain(rows).depthRowsM).toEqual(expected)
  }
})

test('a diagonal outlet cannot empty a hollow, a level route can, and a missing interior stays unknown', () => {
  const closed = terrain([[0, 5, 5], [5, -1, 5], [5, 5, 5]])
  expect(closed.maximumDepthM).toBe(6)
  expect(closed.depressionAreaM2).toBe(4)
  const flat = terrain([[5, -1, 5], [5, -1, 5], [5, 5, 5]])
  expect(flat.maximumDepthM).toBe(0)
  expect(flat.depressionAreaM2).toBe(0)
  const gap = terrain([[5, 5, 5], [5, null, 5], [5, 5, 5]])
  expect(gap.maximumDepthM).toBeNull()
  expect(gap.depressionAreaM2).toBeNull()
  const island = terrain([[null, null, null], [null, 1, null], [null, null, null]])
  expect(island.unresolved).toBe(1)
  expect(island.resolved).toBe(0)
})

test('bounded terrain never wraps across rows and rejects malformed grids', () => {
  expect(() => terrain([[0, 1, 2], [0, 1, 2]])).toThrow()
  expect(() => terrain([[0, 1, 2], [0], [1, 2, 3]])).toThrow()
  expect(() => terrain([[0, 1, 2], [0, NaN, 0], [1, 2, 3]])).toThrow()
  expect(() => terrain(Array.from({ length: 129 }, () => Array(256).fill(0)))).toThrow()
  const flat = terrain(Array.from({ length: 128 }, () => Array(256).fill(-1)))
  expect(flat.resolved).toBe(32768)
  expect(flat.depressionCells).toBe(0)
})

const hash = (text: string) => createHash('sha256').update(text).digest('hex')
test('private map and report retain the two hollows, preserve existing evidence and suppress failed checkpoints', () => {
  const root = mkdtempSync(join(tmpdir(), 'terrain-'))
  try {
    const grid = 'examples/terrain/field.asc', metadata = 'examples/terrain/metadata.json', checks = 'examples/terrain/checkpoints.json'
    const run = (map: string, points = checks, source = grid, sidecar = metadata) =>
      spawnSync('./buddy', ['mapping:depressions', source, sidecar, points, '--format', 'asc', '--map', map], { encoding: 'utf8', timeout: 30000 })
    const path = join(root, 'review.svg')
    const result = run(path)
    expect(result.status).toBe(2)
    const report = JSON.parse(result.stdout), svg = readFileSync(path, 'utf8')
    expect(report.status).toBe('partial')
    expect(report.terrain.depthRowsM[3]).toEqual([0, 0.5, 1, 0.75, 0, 'unresolved', null, 'unresolved', 0])
    expect(report.terrain.depressionAreaM2).toBe(24)
    expect(report.terrain.unresolved).toBe(8)
    expect(report.terrain.missing).toBe(1)
    expect(report.mapSha256).toBe(hash(svg))
    expect(report.irrigationPrescription).toBe(false)
    expect(statSync(path).mode & 0o077).toBe(0)
    expect(svg).toContain('SYNTHETIC EXAMPLE')
    expect(svg).not.toMatch(/500000|4100000|<script|href=/)
    const refused = run(path)
    expect(refused.status).toBe(1)
    expect(refused.stdout).toBe('')
    expect(refused.stderr).not.toContain(root)
    expect(readFileSync(path, 'utf8')).toBe(svg)

    const alternate = join(root, 'other.svg'), points = join(root, 'points.json')
    const request = JSON.parse(readFileSync(checks, 'utf8'))
    request.points[0].elevationM += 2
    writeFileSync(points, JSON.stringify(request))
    const blocked = run(alternate, points)
    expect(blocked.status).toBe(2)
    expect(JSON.parse(blocked.stdout).terrain).toBeNull()
    expect(existsSync(alternate)).toBe(false)

    const complete = readFileSync(grid, 'utf8').replace('8 -9999 8', '8 8 8')
    const desc = JSON.parse(readFileSync(metadata, 'utf8'))
    desc.provenance.sourceSha256 = hash(complete)
    const file = join(root, 'field.asc'), sidecar = join(root, 'metadata.json')
    writeFileSync(file, complete)
    writeFileSync(sidecar, JSON.stringify(desc))
    expect(run(alternate, checks, file, sidecar).status).toBe(1)
    expect(existsSync(alternate)).toBe(false)
    request.metadataSha256 = hash(JSON.stringify(desc))
    request.points[0].elevationM -= 2
    writeFileSync(points, JSON.stringify(request))
    const ready = run(alternate, points, file, sidecar)
    expect(ready.status).toBe(0)
    expect(JSON.parse(ready.stdout).terrain.depressionCells).toBe(15)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 90000)
