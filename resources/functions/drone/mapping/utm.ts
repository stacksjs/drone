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
const forward = [
  n / 2 - 2 * n ** 2 / 3 + 5 * n ** 3 / 16 + 41 * n ** 4 / 180,
  13 * n ** 2 / 48 - 3 * n ** 3 / 5 + 557 * n ** 4 / 1440,
  61 * n ** 3 / 240 - 103 * n ** 4 / 140,
  49561 * n ** 4 / 161280,
]
const degrees = 180 / Math.PI
const wgs84UtmPattern = /^EPSG:32[67](0[1-9]|[1-5][0-9]|60)$/

/** Return true when `crs` is a valid WGS84 UTM EPSG identifier (EPSG:32601..32660 or EPSG:32701..32760). */
export function isWgs84UtmCrs(crs: unknown): crs is string {
  return typeof crs === 'string' && wgs84UtmPattern.test(crs)
}

/** WGS84 UTM metres to GeoJSON longitude and latitude in decimal degrees. */
export function utmPoint(crs: string, east: number, north: number): [number, number] {
  if (!isWgs84UtmCrs(crs) || !Number.isFinite(east) || !Number.isFinite(north)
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
  const deltaLambda = Math.atan2(Math.sinh(y), Math.cos(x))
  // Match utmCoordinates' +-6 degree central-meridian zone-width accuracy guard.
  if (Math.abs(deltaLambda) > 6 / degrees) throw new RangeError('Location is outside the UTM zone')
  const longitude = meridian + deltaLambda * degrees
  const wrappedLongitude = longitude >= -180 && longitude <= 180 ? longitude : (((longitude + 540) % 360) - 180)
  return [Number(wrappedLongitude.toFixed(9)), Number(latitude.toFixed(9))]
}

/** Reusable WGS84-to-UTM projector that validates the CRS once and writes scalar coordinates without allocations. */
export function createUtmProjector(crs: string) {
  if (!isWgs84UtmCrs(crs)) throw new RangeError('Invalid WGS84 location')
  const meridian = Number(crs.slice(-2)) * 6 - 183
  const falseNorthing = crs.startsWith('EPSG:327') ? 10000000 : 0
  const maxLambda = 6 / degrees
  const scaleRadius = 0.9996 * radius
  const f0 = forward[0]!, f1 = forward[1]!, f2 = forward[2]!, f3 = forward[3]!
  return function projectInto(longitude: number, latitude: number, out: { eastM: number, northM: number }): void {
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || Math.abs(longitude) > 180 || latitude < -80 || latitude > 84) {
      throw new RangeError('Invalid WGS84 location')
    }
    const lambda = ((longitude - meridian + 540) % 360 - 180) / degrees
    if (Math.abs(lambda) > maxLambda) throw new RangeError('Location is outside the UTM zone')
    const sine = Math.sin(latitude / degrees)
    const t = Math.sinh(Math.atanh(sine) - eccentricity * Math.atanh(eccentricity * sine))
    const cosLambda = Math.cos(lambda)
    const xi = Math.atan2(t, cosLambda)
    const eta = Math.asinh(Math.sin(lambda) / Math.hypot(t, cosLambda))
    const x = xi
      + f0 * Math.sin(2 * xi) * Math.cosh(2 * eta)
      + f1 * Math.sin(4 * xi) * Math.cosh(4 * eta)
      + f2 * Math.sin(6 * xi) * Math.cosh(6 * eta)
      + f3 * Math.sin(8 * xi) * Math.cosh(8 * eta)
    const y = eta
      + f0 * Math.cos(2 * xi) * Math.sinh(2 * eta)
      + f1 * Math.cos(4 * xi) * Math.sinh(4 * eta)
      + f2 * Math.cos(6 * xi) * Math.sinh(6 * eta)
      + f3 * Math.cos(8 * xi) * Math.sinh(8 * eta)
    const easting = 500000 + scaleRadius * y
    const northing = falseNorthing + scaleRadius * x
    if (!Number.isFinite(easting) || !Number.isFinite(northing) || easting < 100000 || easting > 900000 || northing < 0 || northing > 10000000) {
      throw new RangeError('Location is outside the UTM zone')
    }
    out.eastM = easting
    out.northM = northing
  }
}

/** WGS84 longitude and latitude in decimal degrees to UTM east and north metres in the named zone. */
export function utmCoordinates(crs: string, longitude: number, latitude: number): [number, number] {
  const out = { eastM: 0, northM: 0 }
  createUtmProjector(crs)(longitude, latitude, out)
  return [out.eastM, out.northM]
}

export function utmRectangle(zone: { westMm: number, eastMm: number, southMm: number, northMm: number }, crs: string) {
  const { westMm: w, eastMm: e, southMm: s, northMm: n } = zone
  if (![w, e, s, n].every(Number.isFinite) || w >= e || s >= n) throw new RangeError('Invalid zone extent')
  const ring: number[][] = []
  function edge(x: number, y: number, dx: number, dy: number) {
    const steps = Math.ceil(Math.hypot(dx, dy) / 50000)
    if (steps > 2000) throw new RangeError('Zone too large for field map')
    for (let i = 0; i < steps; i++) ring.push(utmPoint(crs, (x + dx * i / steps) / 1000, (y + dy * i / steps) / 1000))
  }
  edge(w, s, e - w, 0)
  edge(e, s, 0, n - s)
  edge(e, n, w - e, 0)
  edge(w, n, 0, s - n)
  ring.push(ring[0]!)
  if (ring.some((p, i) => i && Math.abs(p[0]! - ring[i - 1]![0]!) > 180)) throw new RangeError('Zone crosses the date line')
  return { type: 'Polygon', coordinates: [ring] }
}
