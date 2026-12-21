import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pestRoute } from '../../resources/functions/drone/agriculture/pests'
import { reviewJoins } from '../../resources/functions/drone/mapping/joins'
import { registerRgbCampaign, verifyRgbJoins } from '../../resources/functions/drone/mapping/registered-rgb'

const route = 'examples/pests/route.json'
const grid = { ...pestRoute(readFileSync(route, 'utf8')), width: 1, height: 1, samplesPerSide: 2, cellMm: 8 }

function mark(x: number, y: number, eastMm = 0) {
  const position: [number, number] = [grid.westMm + x, -grid.northMm + y]
  return new Map([[position.join(), { index: 0, position, offset: { eastMm, northMm: 0, errorMm: Math.abs(eastMm) } }]])
}

test('require the entire common edge, handle both orientations and preserve exact radius and tolerance ties', () => {
  for (const [sources, x, y, across] of [[ [1, 2, 0, 0], 1, 0, 'right' ], [ [2, 0, 1, 0], 0, 1, 'down' ]] as const) {
    const check = (radius: number, shift: number) => reviewJoins(grid, 'visit', radius, 20,
      Uint8Array.from(sources), [mark(x, y, 10), mark(x, y, 10 - shift)])
    expect(check(5, 20)).toMatchObject({ edges: 1, beyondReach: 0, pairsOverTolerance: 0 })
    expect(check(5, 21)).toMatchObject({ beyondReach: 0, pairsOverTolerance: 1 })
    expect(check(4, 20).pairs[0]!.firstBeyondReach).toEqual({ column: 0, row: 0, across })
  }
})

test('do not bridge diagonal pixels, wrap rows, fill missing pixels or borrow marks from another source', () => {
  const check = (pixels: number[]) => reviewJoins(grid, 'visit', 100, 20, Uint8Array.from(pixels),
    [mark(0, 0), mark(0, 1), mark(0, 0)])
  expect(check([0, 1, 2, 0]).edges).toBe(0)
  expect(check([1, 1, 1, 1]).pairs).toEqual([])
  expect(check([1, 2, 3, 3])).toMatchObject({ edges: 3, beyondReach: 2, pairsOverTolerance: 0 })
})

test('verify all sources before reporting common checks, disagreement or unavailable evidence', async () => {
  const root = mkdtempSync(join(tmpdir(), 'joins-'))
  try {
    const maps = join(root, 'registered')
    const { manifestSha256 } = await registerRgbCampaign(route, 'examples/registration/joins.json', maps)
    const run = (visit: string, radius = '3000') => spawnSync(process.execPath,
      ['--no-install', 'bin/drone.ts', 'mapping:joins', maps, manifestSha256, visit, radius],
      { encoding: 'utf8', timeout: 30000 })
    for (const [visit, status, shared, shift, beyond] of [
      ['visit-0', 0, 3, 0, 0], ['visit-1', 2, 3, 30, 0], ['visit-2', 2, 0, null, 34],
    ] as const) {
      const command = run(visit)
      expect(command.status).toBe(status)
      const report = await verifyRgbJoins(maps, manifestSha256, visit, 3000)
      expect(JSON.parse(command.stdout)).toEqual(report)
      expect(report.joins).toMatchObject({ edges: 34, beyondReach: beyond, physicalAlignmentVerified: false })
      expect(report.joins.pairs[0]!.shared).toBe(shared)
      expect(report.joins.pairs[0]!.largest?.shiftMm ?? null).toBe(shift)
    }
    expect((await verifyRgbJoins(maps, manifestSha256, 'visit-0', 1000)).joins.beyondReach).toBeGreaterThan(0)
    expect(run('visit-3').status).toBe(1)
    expect(run('visit-0', '3e3').status).toBe(1)
    writeFileSync(join(maps, 'visit-2.sources'), new Uint8Array(864))
    const bad = run('visit-0')
    expect(bad.status).toBe(1)
    expect(bad.stdout).toBe('')
    expect(bad.stderr).not.toContain(maps)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 200000)
