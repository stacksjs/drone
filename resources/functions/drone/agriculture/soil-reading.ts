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

type Registration = { mapErrorM: number } | { maxOffsetM: number }

// Use the decimal values that survive JSON round trips. Subtracting metre
// coordinates first can put an exact touch on either side of a cell edge.
function commonScale<T extends Array<string | number>>(...values: T) {
  const parts = values.map(value => {
    if (typeof value === 'number' && !Number.isFinite(value)) invalid()
    const raw = value.toString()
    if (!/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw)) invalid()
    const [digits, power = '0'] = raw.toLowerCase().split('e')
    const [whole, fraction = ''] = digits!.split('.')
    return { units: BigInt(whole! + fraction), exponent: Number(power) - fraction.length }
  })
  const base = Math.min(...parts.map(part => part.exponent))
  if (parts.some(part => part.exponent - base > 64)) invalid()
  return parts.map(({ units, exponent }) => units * 10n ** BigInt(exponent - base)) as { [K in keyof T]: bigint }
}

export function soilDecimal(text: string) {
  if (!/^\d{1,10}(\.\d{1,9})?$/.test(text)) invalid()
  const value = Number(text)
  const [entered, stored] = commonScale(text, value)
  if (entered !== stored) invalid()
  return value
}

export function soilPosition(grid: SoilGrid, index: number, eastM: number, northM: number, positionBoundM: number, registration?: Registration) {
  if (!grid || typeof grid !== 'object') invalid()
  numeric(grid.width, 1, 10000, true)
  numeric(grid.height, 1, 10000, true)
  numeric(grid.westM, 0, 1e6)
  numeric(grid.southM, 0, 1e7)
  numeric(grid.cellSizeM, 1e-4, 1e4)
  numeric(index, 0, grid.width * grid.height - 1, true)
  numeric(eastM, 100000, 900000)
  numeric(northM, 0, 1e7)
  numeric(positionBoundM, 0, 100)
  const radius = registration && 'maxOffsetM' in registration
  const limit = registration ? ('maxOffsetM' in registration ? registration.maxOffsetM : registration.mapErrorM) : 0
  numeric(limit, 0, 1000)
  // Sub-nanometre positive coordinates and bounds are normalized consistently with soilDecimal's 1e-9 m resolution
  // so valid near-zero values never trip commonScale's 64-digit exponent spread guard.
  const effectiveNorth = northM > 0 && northM < 1e-9 ? 0 : northM
  const effectiveWest = grid.westM > 0 && grid.westM < 1e-9 ? 0 : grid.westM
  const effectiveSouth = grid.southM > 0 && grid.southM < 1e-9 ? 0 : grid.southM
  const effectiveBound = positionBoundM > 0 && positionBoundM < 1e-9 ? 1e-9 : positionBoundM
  const effectiveLimit = limit > 0 && limit < 1e-9 ? 1e-9 : limit
  const [east, north, west, south, size, bound, allowance] = commonScale(
    eastM, effectiveNorth, effectiveWest, effectiveSouth, grid.cellSizeM, effectiveBound, effectiveLimit,
  )
  // Double all distances to represent half-cell centres exactly.
  const dx = 2n * (east - west) - BigInt(2 * (index % grid.width) + 1) * size
  const dy = 2n * (north - south) - BigInt(2 * (grid.height - Math.floor(index / grid.width)) - 1) * size
  function insideSquare(error: bigint) {
    const space = size - 2n * error
    return -space < dx && dx < space && -space < dy && dy < space
  }
  const inside = insideSquare(bound)
  if (!radius) return { inside, registered: inside && insideSquare(bound + allowance) }
  const remaining = 2n * (allowance - bound)
  return { inside, registered: inside && remaining >= 0n && dx * dx + dy * dy <= remaining * remaining }
}

export function soilReading(input: unknown, grid: SoilGrid, planned: Set<number>, registration?: Registration) {
  const { width, height, depthMm, approvedAtMs } = grid
  const row = record(input, 'index readingId probeId calibrationId depthMm eastM northM positionBoundM measuredAtMs clockBoundMs waterPpm errorPpm')
  const index = numeric(row.index, 0, width * height - 1, true)
  if (!planned.has(index) || row.depthMm !== depthMm) invalid()
  const eastM = numeric(row.eastM, 100000, 900000), northM = numeric(row.northM, 0, 1e7)
  const positionBoundM = numeric(row.positionBoundM, 0, 100)
  const { inside, registered } = soilPosition(grid, index, eastM, northM, positionBoundM, registration)
  if (!inside) invalid()
  const measuredAtMs = time(row.measuredAtMs), clockBoundMs = numeric(row.clockBoundMs, 0, 60000, true)
  if (measuredAtMs - clockBoundMs <= approvedAtMs) invalid()
  const waterPpm = numeric(row.waterPpm, 0, 1e6, true)
  const errorPpm = numeric(row.errorPpm, 0, Math.min(waterPpm, 1e6 - waterPpm), true)
  return {
    index, readingId: id(row.readingId), probeId: id(row.probeId), calibrationId: id(row.calibrationId), depthMm,
    eastM, northM, positionBoundM, measuredAtMs, clockBoundMs, waterPpm, errorPpm, registered,
  }
}
