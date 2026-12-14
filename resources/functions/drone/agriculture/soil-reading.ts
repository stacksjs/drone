import { id, invalid, numeric, record, time } from './canopy-input'

export interface SoilGrid {
  westM: number
  southM: number
  width: number
  height: number
  cellSizeM: number
  depthMm: number
  approvedAtMs: number
}

export function soilCentre(grid: SoilGrid, index: number) {
  const { westM, southM, width, height, cellSizeM } = grid
  return { eastM: westM + (index % width + 0.5) * cellSizeM, northM: southM + (height - Math.floor(index / width) - 0.5) * cellSizeM }
}

export function soilReading(input: unknown, grid: SoilGrid, planned: Set<number>) {
  const { width, height, depthMm, cellSizeM, approvedAtMs } = grid
  const row = record(input, 'index readingId probeId calibrationId depthMm eastM northM positionBoundM measuredAtMs clockBoundMs waterPpm errorPpm')
  const index = numeric(row.index, 0, width * height - 1, true)
  if (!planned.has(index) || row.depthMm !== depthMm) invalid()
  const target = soilCentre(grid, index)
  const eastM = numeric(row.eastM, 100000, 900000), northM = numeric(row.northM, 0, 1e7)
  const positionBoundM = numeric(row.positionBoundM, 0, 100)
  const offset = Math.max(Math.abs(eastM - target.eastM), Math.abs(northM - target.northM))
  if (offset + positionBoundM >= cellSizeM / 2) invalid()
  const measuredAtMs = time(row.measuredAtMs), clockBoundMs = numeric(row.clockBoundMs, 0, 60000, true)
  if (measuredAtMs - clockBoundMs <= approvedAtMs) invalid()
  const waterPpm = numeric(row.waterPpm, 0, 1e6, true)
  const errorPpm = numeric(row.errorPpm, 0, Math.min(waterPpm, 1e6 - waterPpm), true)
  return {
    index, readingId: id(row.readingId), probeId: id(row.probeId), calibrationId: id(row.calibrationId), depthMm,
    eastM, northM, positionBoundM, measuredAtMs, clockBoundMs, waterPpm, errorPpm, offset,
  }
}
