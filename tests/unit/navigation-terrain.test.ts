import { expect, test } from 'bun:test'
import type { TerrainGrid } from '../../resources/functions/drone/navigation/terrain'
import { planTerrainFollowing, terrainGridDownAt, terrainGridHighestDown, validateTerrainGrid } from '../../resources/functions/drone/navigation/terrain'

function grid(rows: number, columns: number, cellM: number, height: (north: number, east: number) => number): TerrainGrid {
  const downM: number[] = []
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) downM.push(-height(row * cellM, column * cellM))
  return { kind: 'grid', originM: [0, 0], cellM, rows, columns, downM }
}
const options = { clearanceM: 5, footprintM: 2, sampleM: 1, maximumGrade: 0.25 }

test('bilinear surface reproduces a plane and the footprint bound never undercuts it', () => {
  const plane = grid(11, 11, 2, (n, e) => 0.1 * n - 0.05 * e)
  expect(terrainGridDownAt(plane, [3, 7])).toBeCloseTo(-(0.3 - 0.35), 12)
  expect(terrainGridDownAt(plane, [21, 0])).toBeNull()
  // Highest ground within 1 m of [10, 10] on that plane is 0.1 * 11 - 0.05 * 9 = 0.65 m; the cell bound is at least that high.
  expect(terrainGridHighestDown(plane, [10, 10], 1)!).toBeLessThanOrEqual(-0.65 + 1e-12)
})

test('a flat field gives a level profile at exactly the clearance plus the half-sample grade margin', () => {
  const plan = planTerrainFollowing(grid(21, 21, 5, () => 0), [[10, 10], [90, 10]], options)
  expect(plan.samples).toHaveLength(81)
  for (const s of plan.samples) expect(s.positionM[2]).toBeCloseTo(-5 - 0.125, 12)
  expect(plan.minimumHeightAboveFootprintM).toBeCloseTo(5.125, 12)
})

test('the profile climbs ahead of a ridge at the grade limit and keeps the clearance everywhere', () => {
  // A 10 m ridge across the path at north 50 m, 10 m wide at its base.
  const ridge = grid(41, 21, 2.5, n => Math.max(0, 10 - 2 * Math.abs(n - 50)))
  const plan = planTerrainFollowing(ridge, [[5, 25], [95, 25]], options)
  for (let i = 1; i < plan.samples.length; i++) {
    const [a, b] = [plan.samples[i - 1]!, plan.samples[i]!]
    expect(Math.abs(b.positionM[2] - a.positionM[2]) / (b.alongM - a.alongM)).toBeLessThanOrEqual(0.25 + 1e-9)
    // Dense check of the straight profile between samples against the true surface.
    for (let k = 0; k <= 10; k++) {
      const f = k / 10, north = a.positionM[0] + (b.positionM[0] - a.positionM[0]) * f, down = a.positionM[2] + (b.positionM[2] - a.positionM[2]) * f
      for (const offset of [-1.5, 0, 1.5]) expect(terrainGridDownAt(ridge, [north, 25 + offset])! - down).toBeGreaterThanOrEqual(5 - 1e-9)
    }
  }
  const top = plan.samples.reduce((best, s) => s.positionM[2] < best.positionM[2] ? s : best)
  expect(top.positionM[2]).toBeLessThanOrEqual(-15)
  // It starts climbing well before the ridge: about (15 - 5) / 0.25 = 40 m ahead of its crest.
  const climbStart = plan.samples.find(s => s.positionM[2] < -5.2)!
  expect(climbStart.alongM).toBeLessThan(15)
  expect(plan.minimumHeightAboveFootprintM).toBeGreaterThanOrEqual(5)
})

test('a spike beside the path inside the footprint still lifts the profile', () => {
  const spike = grid(21, 21, 1, (n, e) => n === 10 && e === 11 ? 8 : 0)
  const without = planTerrainFollowing(spike, [[2, 8], [18, 8]], options), within = planTerrainFollowing(spike, [[2, 10], [18, 10]], options)
  expect(without.highestDownM).toBeCloseTo(-5.125, 12)
  expect(within.highestDownM).toBeLessThanOrEqual(-13)
})

test('invalid grids, paths and settings are refused', () => {
  expect(() => validateTerrainGrid({ kind: 'grid', originM: [0, 0], cellM: 1, rows: 2, columns: 2, downM: [0, 0, 0] })).toThrow('Invalid terrain grid')
  expect(() => validateTerrainGrid({ kind: 'grid', originM: [0, 0], cellM: 0.1, rows: 2, columns: 2, downM: [0, 0, 0, 0] })).toThrow('Invalid terrain grid')
  const flat = grid(5, 5, 1, () => 0)
  expect(() => planTerrainFollowing(flat, [[1, 1], [10, 1]], options)).toThrow('leaves the terrain grid')
  expect(() => planTerrainFollowing(flat, [[2, 2]], options)).toThrow('Invalid terrain following')
  expect(() => planTerrainFollowing(flat, [[2, 2], [2, 3]], { ...options, sampleM: 5 })).toThrow('Invalid terrain following')
})
