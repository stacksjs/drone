import type { SurfaceGeometry } from '../volumes/types'
import { escapeXml } from '../shared/browser-files'
import { volumeLimits } from '../volumes/validation'

type Grid = Extract<SurfaceGeometry, { kind: 'cell-grid' }>

// Priority-Flood on four shared edges. The lowest available spill level always
// visits a cell first. Every cell enters the binary min-heap at most once.
function spillLevels(grid: Grid, gapsDrain: boolean) {
  const { width, height, rows } = grid
  const levels = new Float64Array(width * height).fill(Infinity)
  const heap: number[] = []

  function visit(index: number, level: number) {
    if (levels[index] !== Infinity) return
    const z = rows[Math.floor(index / width)]![index % width]!
    if (z === null) return
    levels[index] = Math.max(z, level)
    let slot = heap.length
    while (slot > 0) {
      const parent = (slot - 1) >> 1
      if (levels[heap[parent]!]! <= levels[index]!) break
      heap[slot] = heap[parent]!
      slot = parent
    }
    heap[slot] = index
  }

  function neighbors(index: number, level: number) {
    if (index % width > 0) visit(index - 1, level)
    if (index % width < width - 1) visit(index + 1, level)
    if (index >= width) visit(index - width, level)
    if (index < width * (height - 1)) visit(index + width, level)
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) visit(index, -Infinity)
      if (gapsDrain && rows[y]![x] === null) neighbors(index, -Infinity)
    }
  }
  while (heap.length) {
    const next = heap[0]!, last = heap.pop()!
    if (heap.length) {
      let slot = 0
      while (slot * 2 + 1 < heap.length) {
        let child = slot * 2 + 1
        if (child + 1 < heap.length && levels[heap[child + 1]!]! < levels[heap[child]!]!) child++
        if (levels[heap[child]!]! >= levels[last]!) break
        heap[slot] = heap[child]!
        slot = child
      }
      heap[slot] = last
    }
    neighbors(next, levels[next]!)
  }
  return levels
}

/** Input is a validated square-cell elevation grid from the checkpoint evaluator. */
export function terrainDepressions(grid: Grid) {
  if (!Number.isSafeInteger(grid.width) || !Number.isSafeInteger(grid.height) || grid.width < 3 || grid.height < 3
    || grid.width * grid.height > volumeLimits.gridCells || grid.rowOrder !== 'north-to-south' || grid.interpretation !== 'piecewise-constant-cell-elevation'
    || !Number.isFinite(grid.cellSizeM) || grid.cellSizeM < 1e-5 || grid.cellSizeM > 1e6 || grid.rows.length !== grid.height)
    throw new RangeError('Invalid terrain grid')
  for (const row of grid.rows) {
    if (row.length !== grid.width) throw new RangeError('Invalid terrain width')
    for (const height of row) {
      if (height !== null && (!Number.isFinite(height) || Math.abs(height) > 1e8)) throw new RangeError('Invalid terrain height')
    }
  }
  const open = spillLevels(grid, true), blocked = spillLevels(grid, false)
  let missing = 0, unresolved = 0, low = 0, maximum = 0, resolvedInterior = 0
  const rows = grid.rows.map((row, y) => row.map((z, x) => {
    if (z === null) { missing++; return null }
    const index = y * grid.width + x
    // Both runs select original elevations, so exact equality is meaningful.
    if (!Number.isFinite(blocked[index]) || blocked[index] !== open[index]) { unresolved++; return 'unresolved' as const }
    if (x > 0 && x < grid.width - 1 && y > 0 && y < grid.height - 1) resolvedInterior++
    const depth = blocked[index]! - z
    if (depth > 0) low++
    maximum = Math.max(maximum, depth)
    return depth
  }))
  const resolved = grid.width * grid.height - missing - unresolved
  return {
    width: grid.width, height: grid.height, cellSizeM: grid.cellSizeM, rowOrder: grid.rowOrder,
    neighbors: 'four-shared-edges', outlets: 'grid-perimeter', missing, unresolved, resolved, resolvedInterior,
    depressionCells: low, depressionAreaM2: resolvedInterior ? low * grid.cellSizeM ** 2 : null,
    maximumDepthM: resolvedInterior ? maximum : null, depthRowsM: rows,
  }
}

/** Static private review map. Only numerical cells and fixed labels enter the SVG. */
export function depressionMap(terrain: ReturnType<typeof terrainDepressions>, synthetic: boolean) {
  const { width, height, depthRowsM, maximumDepthM } = terrain
  const scale = Math.min(640 / width, 460 / height)
  const left = 52 + (640 - width * scale) / 2, top = 130 + (460 - height * scale) / 2
  const legend = [
    ['#e4eadc', 'No depression'],
    ['#a3dce2', 'Lower half of range'],
    ['#11697c', 'Upper half of range'],
    ['#f4c573', 'Gap affects result'],
    ['#c4c9ce', 'Missing elevation'],
  ] as const
  const label = (x: number, y: number, text: string, size = 15, center = false, color = '#173937') =>
    `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" text-anchor="${center ? 'middle' : 'start'}">${escapeXml(text)}</text>`
  const cells: string[] = []
  const strokeWidth = Math.min(1, scale / 25)
  for (const [y, row] of depthRowsM.entries()) {
    const cy = top + y * scale
    if (scale < 48) {
      let x = 0
      while (x < row.length) {
        const d0 = row[x]!
        const category = d0 === null ? 4 : d0 === 'unresolved' ? 3 : d0 === 0 ? 0 : d0 <= maximumDepthM! / 2 ? 1 : 2
        let end = x + 1
        while (end < row.length) {
          const dn = row[end]!
          const nextCat = dn === null ? 4 : dn === 'unresolved' ? 3 : dn === 0 ? 0 : dn <= maximumDepthM! / 2 ? 1 : 2
          if (nextCat !== category) break
          end++
        }
        const cx = left + x * scale
        cells.push(`<rect x="${cx}" y="${cy}" width="${(end - x) * scale}" height="${scale}" fill="${legend[category][0]}" stroke="#ffffff" stroke-width="${strokeWidth}"/>`)
        x = end
      }
      continue
    }
    for (const [x, depth] of row.entries()) {
      const category = depth === null ? 4 : depth === 'unresolved' ? 3 : depth === 0 ? 0 : depth <= maximumDepthM! / 2 ? 1 : 2
      const cx = left + x * scale
      cells.push(`<rect x="${cx}" y="${cy}" width="${scale}" height="${scale}" fill="${legend[category][0]}" stroke="#ffffff" stroke-width="${strokeWidth}"/>`)
      if (depth !== 0) {
        const value = depth === null ? 'NA' : depth === 'unresolved' ? '?' : String(Number(depth.toPrecision(3)))
        if (value.length <= 6) cells.push(label(cx + scale / 2, cy + scale / 2 + 5, value, 13, true, category === 2 ? '#ffffff' : '#173937'))
      }
    }
  }
  const peak = maximumDepthM === null ? 'Unknown' : Number(maximumDepthM.toPrecision(4)) + ' m'
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="680" viewBox="0 0 1000 680" font-family="system-ui,sans-serif">
<title>Terrain depressions, north up</title>
<rect width="1000" height="680" fill="#fbfaf6"/>
${label(52, 46, synthetic ? 'SYNTHETIC EXAMPLE' : 'OPERATOR DATA / UNVERIFIED', 14)}
${label(52, 87, 'Terrain depressions', 32)}
${label(735, 80, 'North up  /  East right')}
${cells.join('')}
${label(735, 160, 'Depth to spill level', 20)}
${label(735, 190, 'Maximum   ' + peak)}
${legend.map(([fill, name], index) => `<rect x="735" y="${220 + index * 43}" width="23" height="23" fill="${fill}"/>` + label(772, 237 + index * 43, name)).join('')}
${label(735, 481, 'Grid   ' + width + ' by ' + height)}
${label(735, 512, 'Cell side   ' + Number(terrain.cellSizeM.toPrecision(5)) + ' m')}
${label(735, 543, 'Depression cells   ' + terrain.depressionCells)}
${label(52, 638, 'Modelled terrain depth in metres. Check low spots on foot before making water management decisions.', 16)}
</svg>\n`
}
