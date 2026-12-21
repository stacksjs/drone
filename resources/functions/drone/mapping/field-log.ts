import { join } from 'node:path'
import { photoArchiveLimits } from '../../artifacts/completed-directory'
import { fullStill } from '../payloads/types'
import { readMissionFile } from '../missions/files'

type Ground = { id: string, eastMm: number, northMm: number, boundMm: number }
type Mark = Ground & { x: number, y: number }
interface Exposure {
  exposureUtcMs: number
  imageSha256?: string
  marks: Set<string>
  registration: { control: Mark[], checks: Mark[] }
}

// Only fixed, machine-readable fields. Diagnostics name the input and row,
// never a farm coordinate, camera identifier or local path.
export class FieldLogError extends Error {}

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new FieldLogError(reason)
}

function *rows(text: string, file: string, header: string, limit: number) {
  const count = header.split(',').length
  const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n', limit + 2)
  check(lines[0] === header && lines.length >= 2 && lines.length <= limit + 1, file + ' header or row count')
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!, at = file + ' row ' + (i + 1)
    check(line.length <= 320 && /^[!-~]+$/.test(line), at)
    const fields = line.split(',')
    check(fields.length === count && fields.every(Boolean), at)
    yield { fields, at }
  }
}

export const requestPattern = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,127}:[1-9]\d{0,2}$/
const pointPattern = /^[a-z][a-z0-9-]{0,63}$/
const integer = /^(0|[1-9]\d{0,10})$/
const coordinate = /^(0|[1-9]\d{0,3})(\.\d{1,18})?$/

export function readFieldLog(crs: string, exposures: string, ground: string, marks: string, mode: 'preview' | 'full' = 'preview') {
  const { width, height } = mode === 'full' ? fullStill : { width: 640, height: 480 }
  const frames = new Map<string, Exposure>()
  for (const { fields, at } of rows(exposures, 'exposures.csv', 'requestId,exposureUtcMs', photoArchiveLimits.photos)) {
    const [request, utc] = fields as [string, string]
    check(requestPattern.test(request) && !frames.has(request) && /^[1-9]\d{12}$/.test(utc), at)
    frames.set(request, { exposureUtcMs: Number(utc), marks: new Set(), registration: { control: [], checks: [] } })
  }
  const points = new Map<string, { control: boolean, ground: Ground }>()
  const positions = new Set<string>(), unused = new Set<string>()
  for (const { fields, at } of rows(ground, 'ground.csv', 'pointId,role,crs,eastMm,northMm,boundMm', 65536)) {
    const [id, role, zone, east, north, bound] = fields as [string, string, string, string, string, string]
    const key = east + ',' + north
    check(pointPattern.test(id) && !points.has(id) && !positions.has(key) && zone === crs
      && (role === 'control' || role === 'check') && [east, north, bound].every(v => integer.test(v)), at)
    points.set(id, { control: role === 'control', ground: { id, eastMm: Number(east), northMm: Number(north), boundMm: Number(bound) } })
    positions.add(key)
    unused.add(id)
  }
  for (const { fields, at } of rows(marks, 'marks.csv', 'requestId,imageSha256,pointId,x,y', frames.size * 132)) {
    const [request, hash, id, x, y] = fields as [string, string, string, string, string]
    const frame = frames.get(request), point = points.get(id)
    check(frame && point && !frame.marks.has(id) && /^[a-f0-9]{64}$/.test(hash)
      && (!frame.imageSha256 || hash === frame.imageSha256) && coordinate.test(x) && coordinate.test(y)
      && Number(x) <= width && Number(y) <= height, at)
    frame.imageSha256 = hash
    frame.marks.add(id)
    unused.delete(id)
    const target = point.control ? frame.registration.control : frame.registration.checks
    check(target.length < (point.control ? 4 : 128), at)
    const { eastMm, northMm, boundMm } = point.ground
    target.push({ id, eastMm, northMm, x: Number(x), y: Number(y), boundMm })
  }
  check(unused.size === 0, 'Unused points in ground.csv')
  const northFirst = (a: Ground, b: Ground) => b.northMm - a.northMm || a.eastMm - b.eastMm
  for (const { registration: { control, checks } } of frames.values()) {
    check(control.length === 4 && checks.length >= 3, 'Each exposure needs four controls and at least three checks')
    // Start at the northernmost mark, then sort around the ground centroid.
    // Preserve the pixel pairing. registerPlane still checks convexity,
    // winding in both spaces and every independent residual.
    const east = control.reduce((sum, p) => sum + p.eastMm, 0) / 4
    const north = control.reduce((sum, p) => sum + p.northMm, 0) / 4
    const angle = (p: Ground) => Math.atan2(p.eastMm - east, p.northMm - north)
    const first = angle(control.toSorted(northFirst)[0]!)
    const clockwise = (p: Ground) => (angle(p) - first + 2 * Math.PI) % (2 * Math.PI)
    control.sort((a, b) => clockwise(a) - clockwise(b) || northFirst(a, b))
    checks.sort(northFirst)
  }
  return {
    take(requestId: string, imageSha256: string) {
      const frame = frames.get(requestId)
      check(frame && frame.imageSha256 === imageSha256, 'Missing or mismatched camera record in field logs')
      frames.delete(requestId)
      return { exposureUtcMs: frame.exposureUtcMs, registration: frame.registration }
    },
    finish() { check(frames.size === 0, 'Extra exposures in field logs') },
  }
}

export async function loadFieldLog(directory: string, crs: string, mode: 'preview' | 'full' = 'preview') {
  const read = (name: string, maxBytes: number) => readMissionFile(join(directory, name), { maxBytes, preserveBom: true })
  return readFieldLog(crs, await read('exposures.csv', 384 * 1024), await read('ground.csv', 8 * 1024 * 1024),
    await read('marks.csv', 16 * 1024 * 1024), mode)
}
