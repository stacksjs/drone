import { isWgs84UtmCrs } from './utm'

interface Grid {
  width: number
  height: number
  samplesPerSide: number
  cellMm: number
  rowMm?: number
  westMm: number
  northMm: number
  crs: string
}

// Classic little-endian TIFF, one uncompressed strip. Callers bound the
// registered raster size and validate WGS84 UTM zones.
export function registeredGeoTiff(plan: Grid, rgba: Uint8Array | Uint8ClampedArray) {
  return raster(plan, rgba, false)
}

export function indexGeoTiff(plan: Grid, float32LE: Uint8Array) {
  return raster(plan, float32LE, true)
}

function raster(plan: Grid, pixels: Uint8Array | Uint8ClampedArray, numeric: boolean) {
  if (!Number.isSafeInteger(plan.width) || plan.width < 1 || !Number.isSafeInteger(plan.height) || plan.height < 1
    || !Number.isSafeInteger(plan.samplesPerSide) || plan.samplesPerSide < 1
    || !Number.isFinite(plan.cellMm) || plan.cellMm <= 0
    || (plan.rowMm !== undefined && (!Number.isFinite(plan.rowMm) || plan.rowMm <= 0))
    || !Number.isFinite(plan.westMm) || !Number.isFinite(plan.northMm)
    || !isWgs84UtmCrs(plan.crs)) throw new RangeError('Invalid GeoTIFF grid or CRS')
  const width = plan.width * plan.samplesPerSide, height = plan.height * plan.samplesPerSide
  const spacing = plan.cellMm / plan.samplesPerSide / 1000
  const rowSpacing = plan.rowMm !== undefined ? plan.rowMm / plan.samplesPerSide / 1000 : spacing
  if (pixels.length !== width * height * 4) throw new RangeError('Unexpected map size')
  const short = 3, long = 4, rational = 5, double = 12
  const tags: [number, number, number[]][] = [
    [256, long, [width]],
    [257, long, [height]],
    [258, short, numeric ? [32] : [8, 8, 8, 8]],
    [259, short, [1]],
    [262, short, [numeric ? 1 : 2]],
    [273, long, [0]], // Strip offset follows all variable-length data.
    [277, short, [numeric ? 1 : 4]],
    [278, long, [height]],
    [279, long, [pixels.length]],
    [282, rational, [1, 1]],
    [283, rational, [1, 1]],
    [284, short, [1]],
    [296, short, [1]],
    numeric ? [339, short, [3]] : [338, short, [2]], // IEEE float or unassociated alpha
    [33550, double, [spacing, rowSpacing, 0]],
    [33922, double, [0, 0, 0, plan.westMm / 1000, plan.northMm / 1000, 0]],
    [34735, short, [
      1, 1, 1, 4, // GeoTIFF 1.1
      1024, 0, 1, 1, // Projected
      1025, 0, 1, 1, // Pixel is area, tie point at outer corner
      3072, 0, 1, Number(plan.crs.slice(5)),
      3076, 0, 1, 9001, // Linear metres
    ]],
  ]
  if (numeric) tags.push([42113, 2, [110, 97, 110, 0]]) // GDAL_NODATA "nan"
  const directoryEnd = 8 + 2 + tags.length * 12 + 4
  const size = (type: number) => type === 2 ? 1 : type === short ? 2 : type === long ? 4 : 8
  const tagCount = (type: number, values: number[]) => type === rational ? values.length / 2 : values.length
  let strip = directoryEnd
  for (const [, type, values] of tags) {
    const length = tagCount(type, values) * size(type)
    if (length > 4) strip += length
  }
  if (strip + pixels.length > 0xFFFFFFFF) throw new RangeError('GeoTIFF exceeds 32-bit TIFF offset limit')
  const bytes = new Uint8Array(strip + pixels.length)
  const view = new DataView(bytes.buffer)
  bytes[0] = 0x49
  bytes[1] = 0x49
  view.setUint16(2, 42, true)
  view.setUint32(4, 8, true)
  view.setUint16(8, tags.length, true)
  let entry = 10, payload = directoryEnd
  for (const [tag, type, values] of tags) {
    const count = tagCount(type, values)
    view.setUint16(entry, tag, true)
    view.setUint16(entry + 2, type, true)
    view.setUint32(entry + 4, count, true)
    let offset = entry + 8
    const length = count * size(type)
    if (length > 4) {
      view.setUint32(offset, payload, true)
      offset = payload
      payload += length
    }
    if (type === rational) {
      for (const value of values) {
        view.setUint32(offset, value, true)
        offset += 4
      }
    }
    else {
      for (const value of values) {
        const resolved = tag === 273 ? strip : value
        if (type === double) view.setFloat64(offset, resolved, true)
        else if (type === long) view.setUint32(offset, resolved, true)
        else if (type === short) view.setUint16(offset, resolved, true)
        else view.setUint8(offset, resolved)
        offset += size(type)
      }
    }
    entry += 12
  }
  bytes.set(pixels, strip)
  return bytes
}
