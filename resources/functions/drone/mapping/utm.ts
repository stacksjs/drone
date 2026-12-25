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
  const deltaLambda = Math.atan2(Math.sinh(y), Math.cos(x))
  // Match utmCoordinates' +-6 degree central-meridian zone-width accuracy guard.
  if (Math.abs(deltaLambda) > 6 / degrees) throw new RangeError('Location is outside the UTM zone')
  const longitude = meridian + deltaLambda * degrees
  return [Number((((longitude + 540) % 360) - 180).toFixed(9)), Number(latitude.toFixed(9))]
}

/** WGS84 longitude and latitude in decimal degrees to UTM east and north metres in the named zone. */
export function utmCoordinates(crs: string, longitude: number, latitude: number): [number, number] {
  if (!/^EPSG:32[67](0[1-9]|[1-5][0-9]|60)$/.test(crs) || !Number.isFinite(longitude) || !Number.isFinite(latitude)
    || Math.abs(longitude) > 180 || latitude < -80 || latitude > 84) throw new RangeError('Invalid WGS84 location')
  const meridian = Number(crs.slice(-2)) * 6 - 183
  const lambda = ((longitude - meridian + 540) % 360 - 180) / degrees, sine = Math.sin(latitude / degrees)
  // Beyond this the location belongs to another zone and the series loses its stated accuracy.
  if (Math.abs(lambda) > 6 / degrees) throw new RangeError('Location is outside the UTM zone')
  const t = Math.sinh(Math.atanh(sine) - eccentricity * Math.atanh(eccentricity * sine))
  const xi = Math.atan2(t, Math.cos(lambda)), eta = Math.asinh(Math.sin(lambda) / Math.hypot(t, Math.cos(lambda)))
  let x = xi, y = eta
  for (const [index, coefficient] of forward.entries()) {
    const k = 2 * (index + 1)
    x += coefficient * Math.sin(k * xi) * Math.cosh(k * eta)
    y += coefficient * Math.cos(k * xi) * Math.sinh(k * eta)
  }
  const easting = 500000 + 0.9996 * radius * y
  const northing = (crs.startsWith('EPSG:327') ? 10000000 : 0) + 0.9996 * radius * x
  if (!Number.isFinite(easting) || !Number.isFinite(northing) || easting < 100000 || easting > 900000 || northing < 0 || northing > 10000000) {
    throw new RangeError('Location is outside the UTM zone')
  }
  return [easting, northing]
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
