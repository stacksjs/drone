import type { VolumeXY } from '../volumes/types'

export interface LandmarkGrid {
  width: number
  height: number
  westMm: number
  northMm: number
  cellMm: number
  radiusMm: number
}

// Shared marks are in the registration plane (east, negative north).
// A single mark must cover the entire square. For each row, the farthest
// vertical edge determines how far both horizontal endpoints can extend.
export function landmarkReach(grid: LandmarkGrid, sites: Iterable<VolumeXY>) {
  const { width, height, westMm, northMm, cellMm, radiusMm } = grid
  const mask = new Uint8Array(width * height)
  for (const [east, south] of sites) {
    const x = east - westMm, y = south + northMm
    for (let row = 0; row < height; row++) {
      const dy = Math.max(y - row * cellMm, (row + 1) * cellMm - y)
      if (dy > radiusMm) continue
      // The radius is capped at 10 km so squared millimetres are exact.
      const dx = Math.floor(Math.sqrt(radiusMm ** 2 - dy ** 2))
      const start = Math.max(0, Math.ceil((x - dx) / cellMm))
      const end = Math.min(width, Math.floor((x + dx) / cellMm))
      if (start < end) mask.fill(1, row * width + start, row * width + end)
    }
  }
  return mask.join('')
}
