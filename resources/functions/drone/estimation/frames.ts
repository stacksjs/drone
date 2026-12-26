import type { SimulationMath } from './simulation-math'
import { simulationLength } from './simulation-math'
import type { SensorVector } from '../sensors/types'
import { wrapAngleRad } from '../internal/math'
export interface GeodeticOrigin { latitudeDeg: number, longitudeDeg: number, ellipsoidHeightM: number }

type Direction = (degrees: number) => [number, number]

function nativeDirection(degrees: number): [number, number] {
  const radians = degrees * Math.PI / 180
  return [Math.cos(radians), Math.sin(radians)]
}

function ecefPosition(point: GeodeticOrigin, direction: Direction): SensorVector {
  if (![point.latitudeDeg, point.longitudeDeg, point.ellipsoidHeightM].every(Number.isFinite) || Math.abs(point.latitudeDeg) > 90 || Math.abs(point.longitudeDeg) > 180 || Math.abs(point.ellipsoidHeightM) > 100000) throw new RangeError('Invalid WGS84 geodetic coordinates')
  const [cosLat, sinLat] = direction(point.latitudeDeg)
  const [cosLon, sinLon] = direction(point.longitudeDeg)
  const a = 6378137
  const flattening = 1 / 298.257223563
  const e2 = flattening * (2 - flattening)
  const n = a / Math.sqrt(1 - e2 * sinLat ** 2)
  return [(n + point.ellipsoidHeightM) * cosLat * cosLon, (n + point.ellipsoidHeightM) * cosLat * sinLon, (n * (1 - e2) + point.ellipsoidHeightM) * sinLat]
}

export function geodeticToEcef(point: GeodeticOrigin): SensorVector {
  return ecefPosition(point, nativeDirection)
}

/** Resolve both ECEF positions and the tangent basis with the same angular convention. */
export function localProjection(origin: GeodeticOrigin, direction: Direction = nativeDirection) {
  const base = ecefPosition(origin, direction)
  const [cosLat, sinLat] = direction(origin.latitudeDeg)
  const [cosLon, sinLon] = direction(origin.longitudeDeg)
  return (point: GeodeticOrigin): SensorVector => {
    const ecef = ecefPosition(point, direction)
    const [x, y, z] = ecef.map((value, i) => value - base[i]!) as SensorVector
    return [-sinLat * cosLon * x - sinLat * sinLon * y + cosLat * z, -sinLon * x + cosLon * y, -cosLat * cosLon * x - cosLat * sinLon * y - sinLat * z]
  }
}

/** Fixed tangent frame, geodetic north/east/down. Height is ellipsoidal, never MSL. */
export function geodeticToNed(point: GeodeticOrigin, origin: GeodeticOrigin): SensorVector {
  return localProjection(origin, nativeDirection)(point)
}
/** Rotate a local NED vector at the fix into the fixed origin's NED axes. */
export function nedRotation(point: GeodeticOrigin, origin: GeodeticOrigin): SensorVector[] {
  const basis = (g: GeodeticOrigin): SensorVector[] => {
    const p = g.latitudeDeg * Math.PI / 180, l = g.longitudeDeg * Math.PI / 180
    return [[-Math.sin(p) * Math.cos(l), -Math.sin(p) * Math.sin(l), Math.cos(p)], [-Math.sin(l), Math.cos(l), 0], [-Math.cos(p) * Math.cos(l), -Math.cos(p) * Math.sin(l), -Math.sin(p)]]
  }
  const from = basis(point), to = basis(origin)
  return to.map(row => from.map(column => row.reduce((sum, n, i) => sum + n * column[i]!, 0)) as SensorVector)
}
export type Quaternion = [number, number, number, number]
export function multiplyQuaternion(a: Quaternion, b: Quaternion): Quaternion {
  const [w, x, y, z] = a, [v, i, j, k] = b
  return [w * v - x * i - y * j - z * k, w * i + x * v + y * k - z * j, w * j - x * k + y * v + z * i, w * k + x * j - y * i + z * v]
}
export function normalizeQuaternion(q: Quaternion, model?: SimulationMath): Quaternion {
  const length = simulationLength(q, model)
  if (!Number.isFinite(length) || length < 1e-12) throw new RangeError('Invalid attitude quaternion')
  return q.map(v => v / length) as Quaternion
}
export function quaternionFromTilt(roll: number, pitch: number): Quaternion {
  return [Math.cos(roll / 2) * Math.cos(pitch / 2), Math.sin(roll / 2) * Math.cos(pitch / 2), Math.cos(roll / 2) * Math.sin(pitch / 2), -Math.sin(roll / 2) * Math.sin(pitch / 2)]
}
export function quaternionEuler(q: Quaternion): SensorVector {
  const [w, x, y, z] = q
  const sinp = 2 * (w * y - z * x)
  if (Math.abs(sinp) >= 1 - 1e-9) {
    const pitch = Math.sign(sinp) * Math.PI / 2
    const yaw = wrapAngleRad(2 * Math.atan2(z, w))
    return [0, pitch, yaw]
  }
  return [Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)), Math.asin(sinp), Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))]
}

// The owned physics world is centred on the equator and prime meridian.
// At |y/x| <= 1e-4 the omitted atan term is bounded by 1e-28 / 7 radians.
function fixtureAngle(y: number, x: number) {
  const t = y / x
  if (!(x > 0 && Math.abs(t) <= 1e-4)) throw new RangeError('Outside simulation angle domain')
  return t * (1 + t * t * (-1 / 3 + t * t / 5))
}

/** Invert the fixed WGS84 tangent frame through ECEF, preserving ellipsoidal height. */
export function nedToGeodetic(positionM: SensorVector, origin: GeodeticOrigin, model?: SimulationMath): GeodeticOrigin {
  if (model && (origin.latitudeDeg !== 0 || origin.longitudeDeg !== 0)) throw new RangeError('Expected simulation origin')
  const angle = model ? fixtureAngle : Math.atan2
  if (!Array.isArray(positionM) || positionM.length !== 3 || positionM.some(n => !Number.isFinite(n) || Math.abs(n) > 100000)) throw new RangeError('Invalid fixed NED coordinates')
  const base = geodeticToEcef(origin), p = origin.latitudeDeg * Math.PI / 180, l = origin.longitudeDeg * Math.PI / 180
  const [north, east, down] = positionM
  const x = base[0] - Math.sin(p) * Math.cos(l) * north - Math.sin(l) * east - Math.cos(p) * Math.cos(l) * down
  const y = base[1] - Math.sin(p) * Math.sin(l) * north + Math.cos(l) * east - Math.cos(p) * Math.sin(l) * down
  const z = base[2] + Math.cos(p) * north - Math.sin(p) * down
  const a = 6378137, flattening = 1 / 298.257223563, e2 = flattening * (2 - flattening), horizontal = simulationLength([x, y], model)
  if (horizontal < 1e-8) return { latitudeDeg: z >= 0 ? 90 : -90, longitudeDeg: origin.longitudeDeg, ellipsoidHeightM: Math.abs(z) - a * (1 - flattening) }
  let latitude = angle(z, horizontal * (1 - e2))
  for (let iteration = 0; iteration < 12; iteration++) {
    const n = a / Math.sqrt(1 - e2 * Math.sin(latitude) ** 2)
    const next = angle(z + e2 * n * Math.sin(latitude), horizontal)
    if (Math.abs(next - latitude) < 1e-15) { latitude = next; break }
    latitude = next
  }
  const n = a / Math.sqrt(1 - e2 * Math.sin(latitude) ** 2)
  const height = horizontal * Math.cos(latitude) + z * Math.sin(latitude) - n * (1 - e2 * Math.sin(latitude) ** 2)
  return { latitudeDeg: latitude * 180 / Math.PI, longitudeDeg: angle(y, x) * 180 / Math.PI, ellipsoidHeightM: height }
}

export function rotateBodyToNedInto(q: Quaternion, vx: number, vy: number, vz: number, out: SensorVector): SensorVector {
  const [w, x, y, z] = q
  const tx = 2 * (y * vz - z * vy)
  const ty = 2 * (z * vx - x * vz)
  const tz = 2 * (x * vy - y * vx)
  out[0] = vx + w * tx + y * tz - z * ty
  out[1] = vy + w * ty + z * tx - x * tz
  out[2] = vz + w * tz + x * ty - y * tx
  return out
}

export function rotateBodyToNed(q: Quaternion, v: SensorVector): SensorVector {
  return rotateBodyToNedInto(q, v[0], v[1], v[2], [0, 0, 0])
}
export const rotateNedToBody = (q: Quaternion, v: SensorVector) => rotateBodyToNed([q[0], -q[1], -q[2], -q[3]], v)

/** Rotation matrix (body to NED) for a unit quaternion, row-major 3 x 3. */
export function quaternionMatrix(q: Quaternion): number[] {
  const [w, x, y, z] = q
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
  ]
}
