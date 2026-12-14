// WGS84 inverse Transverse Mercator. Fourth-order Krüger series for the
// rectifying step, then invert the conformal latitude by fixed-point iteration.
// https://proj.org/en/stable/operations/projections/tmerc.html#mathematical-definition
const f = 1 / 298.257223563
const eccentricity = Math.sqrt(f * (2 - f))
const n = f / (2 - f)
const radius = 6378137 / (1 + n) * (1 + n ** 2 / 4 + n ** 4 / 64)
const inverse = [
  -n / 2 + 2 * n ** 2 / 3 - 37 * n ** 3 / 96 + n ** 4 / 360,
  -(n ** 2) / 48 - n ** 3 / 15 + 437 * n ** 4 / 1440,
  -17 * n ** 3 / 480 + 37 * n ** 4 / 840,
  -4397 * n ** 4 / 161280,
]
const degrees = 180 / Math.PI

/** WGS84 UTM metres to GeoJSON longitude and latitude in decimal degrees. */
export function utmPoint(crs: string, east: number, north: number): [number, number] {
  if (!/^EPSG:32[67](0[1-9]|[1-5][0-9]|60)$/.test(crs) || !Number.isFinite(east) || !Number.isFinite(north)
    || east < 100000 || east > 900000 || north < 0 || north > 10000000) throw new RangeError('Invalid UTM location')
  const south = crs.startsWith('EPSG:327')
  const meridian = Number(crs.slice(-2)) * 6 - 183
  const xi = (north - (south ? 10000000 : 0)) / (0.9996 * radius)
  const eta = (east - 500000) / (0.9996 * radius)
  let x = xi, y = eta
  for (const [index, coefficient] of inverse.entries()) {
    const k = 2 * (index + 1)
    x += coefficient * Math.sin(k * xi) * Math.cosh(k * eta)
    y += coefficient * Math.cos(k * xi) * Math.sinh(k * eta)
  }
  if (Math.abs(x) >= Math.PI / 2) throw new RangeError('Outside UTM latitude range')
  const conformal = Math.asinh(Math.sin(x) / Math.hypot(Math.sinh(y), Math.cos(x)))
  let phi = Math.atan(Math.sinh(conformal))
  for (let i = 0; i < 7; i++) {
    phi = Math.atan(Math.sinh(conformal + eccentricity * Math.atanh(eccentricity * Math.sin(phi))))
  }
  const latitude = phi * degrees
  if (latitude < -80 || latitude > 84) throw new RangeError('Outside UTM latitude range')
  const longitude = meridian + Math.atan2(Math.sinh(y), Math.cos(x)) * degrees
  return [Number((((longitude + 540) % 360) - 180).toFixed(9)), Number(latitude.toFixed(9))]
}
