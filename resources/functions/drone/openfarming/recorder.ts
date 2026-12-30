import type { Telemetry } from '../types'
import type { GeodeticOrigin } from '../estimation/frames'
import { accessSync, appendFileSync, closeSync, constants, existsSync, fdatasyncSync, fstatSync, fsyncSync, mkdirSync, openSync, readdirSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { access, open, readdir, stat } from 'node:fs/promises'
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

/** Push what was written to the disk itself, so that it survives a power cut. */
function settle(path: string, sync: (fd: number) => void) {
  const fd = openSync(path, constants.O_RDONLY)
  try { sync(fd) }
  finally { closeSync(fd) }
}
/** Check before takeoff what `startFlightRecording` needs once the vehicle is armed. */
export function assertRecordingAvailable(root: string, missionId: number): void {
  if (!Number.isSafeInteger(missionId) || missionId < 1) throw new RangeError('Invalid flight number')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  accessSync(root, constants.R_OK | constants.W_OK | constants.X_OK)
  if (existsSync(join(root, `flight-${missionId}`))) throw new Error(`Flight ${missionId} already has a recording`)
}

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
  mkdirSync(directory, { mode: 0o700 })
  let startMs: number
  try {
    makeRoom(root, directory)
    startMs = (options.nowMs ?? (() => performance.now()))()
    writeFileSync(join(directory, 'flight.json'), JSON.stringify({ version: 1, missionId, startedAt: (options.wallClock ?? (() => new Date()))().toISOString() }), { mode: 0o600 })
    settle(join(directory, 'flight.json'), fsyncSync)
    if (process.platform !== 'win32') { settle(directory, fsyncSync); settle(root, fsyncSync) }
  }
  catch (error) {
    rmSync(directory, { recursive: true, force: true })
    throw error
  }

  /** The newest position, for pictures. The track keeps one a second of them. */
  let latest: { atMs: number, point: TrackPoint } | undefined
  let trackedSeconds = -Infinity
  let points = 0
  let settledMs = -Infinity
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
      // One position a second reaches the disk itself, whatever clock the samples carry.
      if (performance.now() - settledMs >= 900) {
        settle(join(directory, 'track.jsonl'), fdatasyncSync)
        if (points === 1 && process.platform !== 'win32') settle(directory, fsyncSync)
        settledMs = performance.now()
      }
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

const maxTrackFileBytes = 8 * 1024 * 1024
const maxSidecarBytes = 4096

/** Raised only when `flight.json` itself is missing, empty, or truncated from a power cut. */
export class IncompleteFlightMetadataError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'IncompleteFlightMetadataError'
  }
}

function readBoundedUtf8Sync(filePath: string, maxBytes: number): string {
  const fd = openSync(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const info = fstatSync(fd)
    if (!info.isFile()) throw new TypeError('Expected regular file')
    if (info.size > maxBytes) throw new RangeError(`File exceeds ${maxBytes} bytes`)
    const buffer = Buffer.alloc(info.size)
    let offset = 0
    while (offset < info.size) {
      const n = readSync(fd, buffer, offset, info.size - offset, null)
      if (n <= 0) break
      offset += n
    }
    return buffer.subarray(0, offset).toString('utf8')
  }
  finally { closeSync(fd) }
}

async function readBoundedUtf8Async(filePath: string, maxBytes: number): Promise<string> {
  const handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new TypeError('Expected regular file')
    if (info.size > maxBytes) throw new RangeError(`File exceeds ${maxBytes} bytes`)
    const buffer = Buffer.alloc(info.size)
    let offset = 0
    while (offset < info.size) {
      const { bytesRead } = await handle.read(buffer, offset, info.size - offset, null)
      if (bytesRead <= 0) break
      offset += bytesRead
    }
    return buffer.subarray(0, offset).toString('utf8')
  }
  finally { await handle.close() }
}

async function fileExistsAsync(filePath: string): Promise<boolean> {
  try { await access(filePath); return true }
  catch { return false }
}

/** Directories of recorded flights, the oldest first. */
export function recordedFlights(root: string): string[] {
  if (!existsSync(root)) return []
  const rows: { path: string, at: number, numeric: number }[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !flightDirectory.test(entry.name)) continue
    const fullPath = join(root, entry.name)
    let info: ReturnType<typeof statSync>
    try { info = statSync(fullPath) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    let about: { startedAt?: unknown } | undefined
    try { about = parseJson(readBoundedUtf8Sync(join(fullPath, 'flight.json'), maxSidecarBytes)) as { startedAt?: unknown } | undefined }
    catch { about = undefined }
    const started = typeof about?.startedAt === 'string' ? Date.parse(about.startedAt) : Number.NaN
    const at = Number.isFinite(started) ? started : (info.birthtimeMs > 0 ? info.birthtimeMs : info.mtimeMs)
    const numeric = Number(entry.name.replace(/^flight-/, ''))
    rows.push({ path: fullPath, at, numeric: Number.isSafeInteger(numeric) ? numeric : Number.MAX_SAFE_INTEGER })
  }
  return rows.sort((a, b) => a.at - b.at || a.numeric - b.numeric || a.path.localeCompare(b.path)).map(entry => entry.path)
}

/** Async version of `recordedFlights` for upload loops. */
export async function recordedFlightsAsync(root: string): Promise<string[]> {
  let entries
  try { entries = await readdir(root, { withFileTypes: true }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const rows: { path: string, at: number, numeric: number }[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !flightDirectory.test(entry.name)) continue
    const fullPath = join(root, entry.name)
    let info: Awaited<ReturnType<typeof stat>>
    try { info = await stat(fullPath) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    let about: { startedAt?: unknown } | undefined
    try { about = parseJson(await readBoundedUtf8Async(join(fullPath, 'flight.json'), maxSidecarBytes)) as { startedAt?: unknown } | undefined }
    catch { about = undefined }
    const started = typeof about?.startedAt === 'string' ? Date.parse(about.startedAt) : Number.NaN
    const at = Number.isFinite(started) ? started : (info.birthtimeMs > 0 ? info.birthtimeMs : info.mtimeMs)
    const numeric = Number(entry.name.replace(/^flight-/, ''))
    rows.push({ path: fullPath, at, numeric: Number.isSafeInteger(numeric) ? numeric : Number.MAX_SAFE_INTEGER })
  }
  return rows.sort((a, b) => a.at - b.at || a.numeric - b.numeric || a.path.localeCompare(b.path)).map(entry => entry.path)
}

function makeRoom(root: string, preserveDirectory?: string) {
  const waiting = recordedFlights(root).filter(dir => dir !== preserveDirectory)
  for (const directory of waiting.slice(0, Math.max(0, waiting.length - maximumWaiting + 1))) rmSync(directory, { recursive: true, force: true })
}

function parseFlightMetadata(rawText: string, directory?: string): { missionId: number, startedAt: string } {
  let about: { version?: unknown, missionId?: unknown, startedAt?: unknown }
  try { about = JSON.parse(rawText) as { version?: unknown, missionId?: unknown, startedAt?: unknown } }
  catch { throw new IncompleteFlightMetadataError('Truncated flight metadata') }
  if (!about || typeof about !== 'object' || about.version !== 1 || !Number.isSafeInteger(about.missionId) || (about.missionId as number) < 1 || typeof about.startedAt !== 'string' || !Number.isFinite(Date.parse(about.startedAt))) throw new TypeError('Unreadable flight recording')
  const missionId = about.missionId as number
  if (directory) {
    const dirName = directory.split(/[\\/]/).at(-1) ?? ''
    if (flightDirectory.test(dirName) && dirName !== `flight-${missionId}`) throw new TypeError('Flight directory name does not match metadata missionId')
  }
  return { missionId, startedAt: about.startedAt }
}

function parseTrackLines(trackText: string): TrackPoint[] {
  const points: TrackPoint[] = []
  for (const line of trackText.split('\n')) {
    const point = parseJson(line)
    if (Array.isArray(point) && point.length === 6
      && typeof point[0] === 'number' && Number.isFinite(point[0])
      && (points.length ? point[0] > points.at(-1)![0] : point[0] >= 0)
      && typeof point[1] === 'number' && Number.isFinite(point[1]) && Math.abs(point[1]) <= 90
      && typeof point[2] === 'number' && Number.isFinite(point[2]) && Math.abs(point[2]) <= 180
      && typeof point[3] === 'number' && Number.isFinite(point[3])
      && (point[4] === null || (typeof point[4] === 'number' && Number.isFinite(point[4])))
      && (point[5] === null || (typeof point[5] === 'number' && Number.isFinite(point[5]) && point[5] >= 0 && point[5] <= 100))) {
      points.push(point as TrackPoint)
    }
  }
  return points
}

function parsePictureMeta(raw: unknown, file: string): RecordedPicture | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const place = raw as Record<string, unknown>
  if (typeof place.offsetSeconds === 'number' && Number.isFinite(place.offsetSeconds) && place.offsetSeconds >= 0
    && typeof place.latitude === 'number' && Number.isFinite(place.latitude) && Math.abs(place.latitude) <= 90
    && typeof place.longitude === 'number' && Number.isFinite(place.longitude) && Math.abs(place.longitude) <= 180
    && typeof place.altitudeM === 'number' && Number.isFinite(place.altitudeM)) {
    return { offsetSeconds: place.offsetSeconds, latitude: place.latitude, longitude: place.longitude, altitudeM: place.altitudeM, file }
  }
  return null
}

/** Read a recording back. Lines and pictures that a power cut left half written are skipped. */
export function readRecording(directory: string): FlightRecording {
  let metadataText: string
  try { metadataText = readBoundedUtf8Sync(join(directory, 'flight.json'), maxSidecarBytes) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new IncompleteFlightMetadataError('Missing flight metadata')
    throw error
  }
  const { missionId, startedAt } = parseFlightMetadata(metadataText, directory)
  const track = join(directory, 'track.jsonl')
  let points: TrackPoint[] = []
  if (existsSync(track)) {
    points = parseTrackLines(readBoundedUtf8Sync(track, maxTrackFileBytes))
  }
  const pictures: RecordedPicture[] = []
  for (const name of readdirSync(directory).filter(name => /^picture-\d+\.json$/.test(name)).sort()) {
    const file = join(directory, name.replace(/json$/, 'jpg'))
    if (!existsSync(file)) continue
    let raw: unknown
    try { raw = parseJson(readBoundedUtf8Sync(join(directory, name), maxSidecarBytes)) }
    catch { continue }
    const parsed = parsePictureMeta(raw, file)
    if (parsed) pictures.push(parsed)
  }
  return { directory, missionId, startedAt, ended: existsSync(join(directory, 'ended')), points: thin(points, recordingLimits.points), pictures: pictures.slice(0, recordingLimits.pictures) }
}

/** Async version of `readRecording` for upload loops. */
export async function readRecordingAsync(directory: string): Promise<FlightRecording> {
  let metadataText: string
  try { metadataText = await readBoundedUtf8Async(join(directory, 'flight.json'), maxSidecarBytes) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new IncompleteFlightMetadataError('Missing flight metadata')
    throw error
  }
  const { missionId, startedAt } = parseFlightMetadata(metadataText, directory)
  const track = join(directory, 'track.jsonl')
  let points: TrackPoint[] = []
  if (await fileExistsAsync(track)) {
    points = parseTrackLines(await readBoundedUtf8Async(track, maxTrackFileBytes))
  }
  const pictures: RecordedPicture[] = []
  const names = (await readdir(directory)).filter(name => /^picture-\d+\.json$/.test(name)).sort()
  for (const name of names) {
    const file = join(directory, name.replace(/json$/, 'jpg'))
    if (!(await fileExistsAsync(file))) continue
    let raw: unknown
    try { raw = parseJson(await readBoundedUtf8Async(join(directory, name), maxSidecarBytes)) }
    catch { continue }
    const parsed = parsePictureMeta(raw, file)
    if (parsed) pictures.push(parsed)
  }
  return { directory, missionId, startedAt, ended: await fileExistsAsync(join(directory, 'ended')), points: thin(points, recordingLimits.points), pictures: pictures.slice(0, recordingLimits.pictures) }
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
