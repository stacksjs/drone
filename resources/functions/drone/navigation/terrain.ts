/**
 * Gridded terrain in LOCAL_NED. Samples are surface down coordinates (down positive, so higher ground
 * is more negative) on a regular north-east grid whose first sample sits at `originM`, the south-west
 * corner. Between samples the surface is bilinear, so every value inside a cell lies between its four
 * corner samples: the least corner down value of every cell a footprint touches bounds the highest
 * ground under that footprint.
 */
export interface TerrainGrid {
  kind: 'grid'
  originM: [number, number]
  cellM: number
  rows: number
  columns: number
  /** Row-major surface down values, `rows` north samples of `columns` east samples. */
  downM: number[]
}

export const terrainGridLimits = Object.freeze({ cellM: [0.5, 100] as const, samples: [2, 512] as const, total: 262144, downM: 1000 })

export function validateTerrainGrid(grid: TerrainGrid): TerrainGrid {
  const [minCell, maxCell] = terrainGridLimits.cellM, [minSamples, maxSamples] = terrainGridLimits.samples
  if (!grid || grid.kind !== 'grid' || !Array.isArray(grid.originM) || grid.originM.length !== 2 || !grid.originM.every(Number.isFinite)
    || !Number.isFinite(grid.cellM) || grid.cellM < minCell || grid.cellM > maxCell
    || !Number.isSafeInteger(grid.rows) || !Number.isSafeInteger(grid.columns) || grid.rows < minSamples || grid.columns < minSamples || grid.rows > maxSamples || grid.columns > maxSamples
    || grid.rows * grid.columns > terrainGridLimits.total || !Array.isArray(grid.downM) || grid.downM.length !== grid.rows * grid.columns
    || !grid.downM.every(n => Number.isFinite(n) && Math.abs(n) <= terrainGridLimits.downM))
    throw new RangeError('Invalid terrain grid: 0.5..100m cells, 2..512 samples a side, finite down values within 1000m')
  return grid
}

const sample = (grid: TerrainGrid, row: number, column: number) => grid.downM[row * grid.columns + column]!

/** Bilinear surface down at a north-east point, or null outside the grid. */
export function terrainGridDownAt(grid: TerrainGrid, point: [number, number]): number | null {
  validateTerrainGrid(grid)
  if (!Array.isArray(point) || point.length !== 2 || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) throw new RangeError('Invalid terrain query point')
  const u = (point[0] - grid.originM[0]) / grid.cellM, v = (point[1] - grid.originM[1]) / grid.cellM
  if (!(u >= 0 && v >= 0 && u <= grid.rows - 1 && v <= grid.columns - 1)) return null
  const row = Math.min(Math.floor(u), grid.rows - 2), column = Math.min(Math.floor(v), grid.columns - 2), fu = u - row, fv = v - column
  return (1 - fu) * ((1 - fv) * sample(grid, row, column) + fv * sample(grid, row, column + 1)) + fu * ((1 - fv) * sample(grid, row + 1, column) + fv * sample(grid, row + 1, column + 1))
}

/** Internal fast path when the caller has already validated `grid`. */
export function terrainGridHighestDownValidated(grid: TerrainGrid, point: [number, number], radiusM: number): number | null {
  if (!Array.isArray(point) || point.length !== 2 || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) throw new RangeError('Invalid terrain query point')
  if (!Number.isFinite(radiusM) || radiusM < 0) throw new RangeError('Invalid terrain footprint radius')
  const u0 = (point[0] - radiusM - grid.originM[0]) / grid.cellM, u1 = (point[0] + radiusM - grid.originM[0]) / grid.cellM
  const v0 = (point[1] - radiusM - grid.originM[1]) / grid.cellM, v1 = (point[1] + radiusM - grid.originM[1]) / grid.cellM
  if (!(u0 >= 0 && v0 >= 0 && u1 <= grid.rows - 1 && v1 <= grid.columns - 1)) return null
  let highest = Infinity
  for (let row = Math.floor(u0); row <= Math.min(Math.ceil(u1), grid.rows - 1); row++) {
    for (let column = Math.floor(v0); column <= Math.min(Math.ceil(v1), grid.columns - 1); column++) highest = Math.min(highest, sample(grid, row, column))
  }
  return highest
}

/** Least down value (highest ground) of every cell touched by the square around a disk, or null if it leaves the grid. */
export function terrainGridHighestDown(grid: TerrainGrid, point: [number, number], radiusM: number): number | null {
  validateTerrainGrid(grid)
  return terrainGridHighestDownValidated(grid, point, radiusM)
}

export interface TerrainFollowingOptions {
  /** Least height above the highest ground under the footprint. */
  clearanceM: number
  /** Horizontal radius around the path whose ground the clearance covers, for tracking error. */
  footprintM: number
  /** Profile sample spacing along the path. Must not exceed twice the footprint. */
  sampleM: number
  /** Largest climb or descent per horizontal metre. */
  maximumGrade: number
}

export interface TerrainFollowingSample { alongM: number, positionM: [number, number, number], highestGroundDownM: number }

/**
 * Lowest altitude profile along a horizontal path that keeps the clearance and never exceeds the
 * grade. In down coordinates the profile is z(s) = min over s' of (r(s') + grade |s - s'|), where r is
 * the required down at each sample: it climbs ahead of rising ground at the grade limit instead of
 * meeting it. Two linear passes compute it exactly on the samples.
 *
 * Guarantee: every point of the straight-line profile between samples stays at least the clearance
 * above all ground within `footprintM - sampleM / 2` of the path. Each requirement is tightened by
 * the most the grade lets the profile rise over half a sample.
 */
export function planTerrainFollowing(grid: TerrainGrid, pathM: [number, number][], options: TerrainFollowingOptions) {
  validateTerrainGrid(grid)
  const { clearanceM, footprintM, sampleM, maximumGrade } = options
  if (!Array.isArray(pathM) || pathM.length < 2 || pathM.length > 64 || !pathM.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))
    || !Number.isFinite(clearanceM) || clearanceM < 0.5 || clearanceM > 120 || !Number.isFinite(footprintM) || footprintM < 0 || footprintM > 50
    || !Number.isFinite(sampleM) || sampleM < 0.1 || sampleM > 2 * footprintM || sampleM > 50 || !Number.isFinite(maximumGrade) || maximumGrade < 0.02 || maximumGrade > 2)
    throw new RangeError('Invalid terrain following: 2..64 path points, 0.5..120m clearance, 0..50m footprint, 0.1m to twice the footprint sampling and 0.02..2 grade')
  let plannedSamples = 1
  for (let i = 1; i < pathM.length; i++) {
    const a = pathM[i - 1]!, b = pathM[i]!, leg = Math.hypot(b[0] - a[0], b[1] - a[1])
    plannedSamples += Math.max(1, Math.ceil(leg / sampleM))
    if (plannedSamples > 20000) throw new RangeError('Terrain following exceeds 20000 samples')
  }
  const points: { alongM: number, point: [number, number] }[] = []
  let along = 0
  for (let i = 1; i < pathM.length; i++) {
    const a = pathM[i - 1]!, b = pathM[i]!, leg = Math.hypot(b[0] - a[0], b[1] - a[1]), steps = Math.max(1, Math.ceil(leg / sampleM))
    for (let k = i === 1 ? 0 : 1; k <= steps; k++) points.push({ alongM: along + leg * k / steps, point: [a[0] + (b[0] - a[0]) * k / steps, a[1] + (b[1] - a[1]) * k / steps] })
    along += leg
  }
  const ground = points.map(p => terrainGridHighestDownValidated(grid, p.point, footprintM))
  if (ground.some(g => g === null)) throw new RangeError('Terrain following path leaves the terrain grid')
  const required = ground.map(g => g! - clearanceM - maximumGrade * sampleM / 2)
  const profile = [...required]
  for (let i = 1; i < profile.length; i++) profile[i] = Math.min(profile[i]!, profile[i - 1]! + maximumGrade * (points[i]!.alongM - points[i - 1]!.alongM))
  for (let i = profile.length - 2; i >= 0; i--) profile[i] = Math.min(profile[i]!, profile[i + 1]! + maximumGrade * (points[i + 1]!.alongM - points[i]!.alongM))
  const samples: TerrainFollowingSample[] = points.map((p, i) => ({ alongM: p.alongM, positionM: [p.point[0], p.point[1], profile[i]!], highestGroundDownM: ground[i]! }))
  let minimumHeightAboveFootprintM = Infinity, maximumHeightAboveFootprintM = -Infinity, highestDownM = Infinity
  for (let i = 0; i < samples.length; i++) {
    const h = samples[i]!.highestGroundDownM - samples[i]!.positionM[2]
    if (h < minimumHeightAboveFootprintM) minimumHeightAboveFootprintM = h
    if (h > maximumHeightAboveFootprintM) maximumHeightAboveFootprintM = h
    if (profile[i]! < highestDownM) highestDownM = profile[i]!
  }
  return {
    evidence: 'declared-terrain-grid' as const,
    lengthM: along,
    samples,
    minimumHeightAboveFootprintM,
    maximumHeightAboveFootprintM,
    highestDownM,
    limitations: ['declared-grid-not-surveyed', 'no-obstacles-or-vegetation', 'footprint-is-a-tracking-allowance', 'grade-is-not-a-vehicle-climb-model'],
  }
}
