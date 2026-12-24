import type { Telemetry } from '../types'
import type { GeodeticOrigin } from '../estimation/frames'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { nedToGeodetic } from '../estimation/frames'

/**
 * Keeps what a flight looked like: where the vehicle was, once a second, and a
 * picture from its camera every few seconds. Everything goes to disk as it
 * happens, so a flight that ends with a flat battery still has its recording.
 * It observes and never commands.
 *
 * Positions are the ones the flight controller reported. A receive-only link never
 * qualifies them (`positionHealthy` stays false there), which is fine for looking
 * back at a flight and not for anything that steers one.
 */

/** What Open Farming accepts for one flight. */
export const recordingLimits = { points: 5400, pictures: 240, pictureBytes: 300 * 1024 } as const
/** Recordings waiting for a connection. The oldest go first: a card that is full records nothing at all. */
const maximumWaiting = 20
const airborneM = 1.5
/** A picture belongs to the position measured closest to it, or to none. */
const maximumPositionGapMs = 2000

/** `[seconds, latitude, longitude, height m, heading deg, battery %]` */
export type TrackPoint = [number, number, number, number, number | null, number | null]
export interface RecordedPicture {
  file: string
  offsetSeconds: number
  latitude: number
  longitude: number
  altitudeM: number
}
export interface FlightRecording {
  directory: string
  missionId: number
  startedAt: string
  ended: boolean
  points: TrackPoint[]
  pictures: RecordedPicture[]
}
export interface FlightRecorder {
  readonly directory: string
  telemetry: (sample: Telemetry) => void
  picture: (jpeg: Uint8Array, capturedAtMs: number) => boolean
  finish: () => { points: number, pictures: number }
}

const flightDirectory = /^flight-([1-9]\d{0,15})$/
const round = (value: number, digits: number) => Number(value.toFixed(digits))
const isJpeg = (bytes: Uint8Array) => bytes.length > 4 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF

export function startFlightRecording(options: {
  root: string
  missionId: number
  /** Where local north, east and down are zero. */
  origin: GeodeticOrigin
  /** The clock telemetry and pictures are stamped with. */
  nowMs?: () => number
  wallClock?: () => Date
}): FlightRecorder {
  const { root, missionId, origin } = options
  if (!Number.isSafeInteger(missionId) || missionId < 1) throw new RangeError('Invalid flight number')
  if (!(Math.abs(origin.latitudeDeg) <= 90) || !(Math.abs(origin.longitudeDeg) <= 180) || !Number.isFinite(origin.ellipsoidHeightM)) throw new RangeError('Invalid recording origin')
  const directory = join(root, `flight-${missionId}`)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  if (existsSync(directory)) throw new Error(`Flight ${missionId} already has a recording`)
  makeRoom(root)
  mkdirSync(directory, { mode: 0o700 })
  const startMs = (options.nowMs ?? (() => performance.now()))()
  writeFileSync(join(directory, 'flight.json'), JSON.stringify({ version: 1, missionId, startedAt: (options.wallClock ?? (() => new Date()))().toISOString() }), { mode: 0o600 })

  /** The newest position, for pictures. The track keeps one a second of them. */
  let latest: { atMs: number, point: TrackPoint } | undefined
  let trackedSeconds = -Infinity
  let points = 0
  let closed = false
  let everyMs = 5000
  let lastPictureMs = -Infinity
  let pictures: string[] = []

  return {
    directory,
    telemetry(sample) {
      if (closed) return
      const { north, east, down } = sample.position
      if (![north, east, down, sample.receivedAtMs].every(Number.isFinite)) return
      const seconds = round((sample.receivedAtMs - startMs) / 1000, 2)
      // A link can repeat a sample or deliver one late.
      if (seconds < 0 || latest && sample.receivedAtMs <= latest.atMs) return
      const place = nedToGeodetic([north, east, down], origin)
      const battery = Number.isFinite(sample.batteryPercent) && sample.batteryPercent >= 0 && sample.batteryPercent <= 100 ? round(sample.batteryPercent, 1) : null
      const point: TrackPoint = [seconds, round(place.latitudeDeg, 7), round(place.longitudeDeg, 7), round(-down, 1), null, battery]
      latest = { atMs: sample.receivedAtMs, point }
      if (seconds - trackedSeconds < 0.95) return
      if (points >= 100_000) return
      appendFileSync(join(directory, 'track.jsonl'), `${JSON.stringify(point)}\n`, { mode: 0o600 })
      trackedSeconds = seconds
      points++
    },
    picture(jpeg, capturedAtMs) {
      if (closed || !latest || capturedAtMs < startMs || capturedAtMs - lastPictureMs < everyMs) return false
      // On the ground the camera sees the people around it, and nothing of the field.
      if (latest.point[3] < airborneM || Math.abs(capturedAtMs - latest.atMs) > maximumPositionGapMs) return false
      if (!isJpeg(jpeg) || jpeg.length > recordingLimits.pictureBytes) return false
      const offsetSeconds = round((capturedAtMs - startMs) / 1000, 2)
      const name = `picture-${String(Math.round(offsetSeconds * 1000)).padStart(9, '0')}`
      writeFileSync(join(directory, `${name}.jpg`), jpeg, { mode: 0o600 })
      // Written second: a picture without it was cut off and is left out.
      writeFileSync(join(directory, `${name}.json`), JSON.stringify({ offsetSeconds, latitude: latest.point[1], longitude: latest.point[2], altitudeM: latest.point[3] }), { mode: 0o600 })
      pictures.push(name)
      lastPictureMs = capturedAtMs
      if (pictures.length >= recordingLimits.pictures) {
        // A longer flight than expected: keep every second one, spread over the whole of it.
        for (const dropped of pictures.filter((_, i) => i % 2 === 1)) removePicture(directory, dropped)
        pictures = pictures.filter((_, i) => i % 2 === 0)
        everyMs *= 2
      }
      return true
    },
    finish() {
      if (!closed) {
        closed = true
        writeFileSync(join(directory, 'ended'), '', { mode: 0o600 })
      }
      return { points, pictures: pictures.length }
    },
  }
}

function removePicture(directory: string, name: string) {
  rmSync(join(directory, `${name}.json`), { force: true })
  rmSync(join(directory, `${name}.jpg`), { force: true })
}

/** Directories of recorded flights, the oldest first. */
export function recordedFlights(root: string): string[] {
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && flightDirectory.test(entry.name))
    .map(entry => {
      const fullPath = join(root, entry.name)
      const stat = statSync(fullPath)
      const about = existsSync(join(fullPath, 'flight.json')) ? parseJson(readFileSync(join(fullPath, 'flight.json'), 'utf8')) as { startedAt?: unknown } | undefined : undefined
      const started = typeof about?.startedAt === 'string' ? Date.parse(about.startedAt) : Number.NaN
      const at = Number.isFinite(started) ? started : (stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs)
      const numeric = Number(entry.name.replace(/^flight-/, ''))
      return { path: fullPath, at, numeric: Number.isSafeInteger(numeric) ? numeric : Number.MAX_SAFE_INTEGER }
    })
    .sort((a, b) => a.at - b.at || a.numeric - b.numeric || a.path.localeCompare(b.path))
    .map(entry => entry.path)
}

function makeRoom(root: string) {
  const waiting = recordedFlights(root)
  for (const directory of waiting.slice(0, Math.max(0, waiting.length - maximumWaiting + 1))) rmSync(directory, { recursive: true, force: true })
}

const maxTrackFileBytes = 8 * 1024 * 1024

/** Read a recording back. Lines and pictures that a power cut left half written are skipped. */
export function readRecording(directory: string): FlightRecording {
  const about = JSON.parse(readFileSync(join(directory, 'flight.json'), 'utf8')) as { version?: unknown, missionId?: unknown, startedAt?: unknown }
  if (about.version !== 1 || !Number.isSafeInteger(about.missionId) || typeof about.startedAt !== 'string' || !Number.isFinite(Date.parse(about.startedAt))) throw new TypeError('Unreadable flight recording')
  const track = join(directory, 'track.jsonl')
  const points: TrackPoint[] = []
  if (existsSync(track)) {
    if (statSync(track).size > maxTrackFileBytes) throw new RangeError('Flight track recording exceeds 8 MiB')
    for (const line of readFileSync(track, 'utf8').split('\n')) {
      const point = parseJson(line)
      if (Array.isArray(point) && point.length === 6
        && typeof point[0] === 'number' && Number.isFinite(point[0]) && point[0] > (points.at(-1)?.[0] ?? -1)
        && typeof point[1] === 'number' && Number.isFinite(point[1]) && Math.abs(point[1]) <= 90
        && typeof point[2] === 'number' && Number.isFinite(point[2]) && Math.abs(point[2]) <= 180
        && typeof point[3] === 'number' && Number.isFinite(point[3])
        && (point[4] === null || (typeof point[4] === 'number' && Number.isFinite(point[4])))
        && (point[5] === null || (typeof point[5] === 'number' && Number.isFinite(point[5]) && point[5] >= 0 && point[5] <= 100))) {
        points.push(point as TrackPoint)
      }
    }
  }
  const pictures: RecordedPicture[] = []
  for (const name of readdirSync(directory).filter(name => /^picture-\d+\.json$/.test(name)).sort()) {
    const file = join(directory, name.replace(/json$/, 'jpg'))
    const raw = parseJson(readFileSync(join(directory, name), 'utf8'))
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && existsSync(file)) {
      const place = raw as Record<string, unknown>
      if (typeof place.offsetSeconds === 'number' && Number.isFinite(place.offsetSeconds) && place.offsetSeconds >= 0
        && typeof place.latitude === 'number' && Number.isFinite(place.latitude) && Math.abs(place.latitude) <= 90
        && typeof place.longitude === 'number' && Number.isFinite(place.longitude) && Math.abs(place.longitude) <= 180
        && typeof place.altitudeM === 'number' && Number.isFinite(place.altitudeM)) {
        pictures.push({ offsetSeconds: place.offsetSeconds, latitude: place.latitude, longitude: place.longitude, altitudeM: place.altitudeM, file })
      }
    }
  }
  return { directory, missionId: about.missionId as number, startedAt: about.startedAt, ended: existsSync(join(directory, 'ended')), points: thin(points, recordingLimits.points), pictures: pictures.slice(0, recordingLimits.pictures) }
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text) }
  catch { return undefined }
}

/** At most `limit` points, spread evenly, always with the first and the last. */
function thin(points: TrackPoint[], limit: number): TrackPoint[] {
  if (points.length <= limit) return points
  return Array.from({ length: limit }, (_, i) => points[Math.round(i * (points.length - 1) / (limit - 1))]!)
}
