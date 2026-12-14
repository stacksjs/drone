interface Grid {
  width: number
  height: number
  samplesPerSide: number
  cellMm: number
  westMm: number
  northMm: number
  crs: string
}

// Classic little-endian TIFF, one uncompressed strip. Callers bound the
// registered raster size and validate WGS84 UTM zones.
export function registeredGeoTiff(plan: Grid, rgba: Uint8Array | Uint8ClampedArray) {
  const width = plan.width * plan.samplesPerSide, height = plan.height * plan.samplesPerSide
  const spacing = plan.cellMm / plan.samplesPerSide / 1000
  if (rgba.length !== width * height * 4) throw new RangeError('Unexpected map size')
  const short = 3, long = 4, double = 12
  const tags: [number, number, number[]][] = [
    [256, long, [width]],
    [257, long, [height]],
    [258, short, [8, 8, 8, 8]],
    [259, short, [1]],
    [262, short, [2]], // RGB
    [273, long, [0]], // Strip offset follows all variable-length data.
    [277, short, [4]],
    [278, long, [height]],
    [279, long, [rgba.length]],
    [284, short, [1]],
    [338, short, [2]], // Unassociated alpha
    [33550, double, [spacing, spacing, 0]],
    [33922, double, [0, 0, 0, plan.westMm / 1000, plan.northMm / 1000, 0]],
    [34735, short, [
      1, 1, 1, 3, // GeoTIFF 1.1
      1024, 0, 1, 1, // Projected
      1025, 0, 1, 1, // Pixel is area, tie point at outer corner
      3072, 0, 1, Number(plan.crs.slice(5)),
    ]],
  ]
  const directoryEnd = 8 + 2 + tags.length * 12 + 4
  const size = (type: number) => type === short ? 2 : type === long ? 4 : 8
  let strip = directoryEnd
  for (const [, type, values] of tags) {
    const length = values.length * size(type)
    if (length > 4) strip += length
  }
  const bytes = Buffer.alloc(strip + rgba.length)
  bytes.write('II')
  bytes.writeUInt16LE(42, 2)
  bytes.writeUInt32LE(8, 4)
  bytes.writeUInt16LE(tags.length, 8)
  let entry = 10, payload = directoryEnd
  for (const [tag, type, values] of tags) {
    bytes.writeUInt16LE(tag, entry)
    bytes.writeUInt16LE(type, entry + 2)
    bytes.writeUInt32LE(values.length, entry + 4)
    let offset = entry + 8
    const length = values.length * size(type)
    if (length > 4) {
      bytes.writeUInt32LE(payload, offset)
      offset = payload
      payload += length
    }
    for (const value of values) {
      if (type === double) bytes.writeDoubleLE(value, offset)
      else bytes.writeUIntLE(tag === 273 ? strip : value, offset, size(type))
      offset += size(type)
    }
    entry += 12
  }
  bytes.set(rgba, strip)
  return bytes
}
