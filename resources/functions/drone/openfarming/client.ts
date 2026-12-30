import { randomBytes, randomInt } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, fsyncSync, linkSync, openSync, readSync, unlinkSync, writeSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { FlightRecording } from './recorder'
import { withTimeoutSignal } from '../shared/browser-files'
import { recordingLimits } from './recorder'

/** Raised when a local recorded picture cannot be read or violates local upload limits. */
export class LocalPictureError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LocalPictureError'
  }
}

/** A local fault that can pass, such as too many open files. The picture itself may be fine, so it is kept. */
export class LocalReadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LocalReadError'
  }
}
/** The file is missing or is not a picture this drone wrote. Trying again changes nothing. */
const unusablePictureCodes = new Set(['ENOENT', 'ELOOP', 'ENOTDIR', 'EISDIR', 'EACCES'])

/** What the vehicle carries, in the words Open Farming uses. */
export const payloads = ['rgb', 'multispectral', 'thermal', 'lidar', 'hopper', 'speaker'] as const

/** The drone's side of Open Farming: https://openfarm.ing/docs/guide/integrations#connecting-a-drone */
export interface OpenFarmingClient {
  checkIn: (report: DroneReport) => Promise<Answer>
  sendTrack: (flight: FlightRecording) => Promise<Answer>
  sendPicture: (missionId: number, sequence: number, picture: FlightRecording['pictures'][number]) => Promise<Answer>
}
export interface DroneReport {
  setupCode?: string
  serial: string
  model: string
  payload: typeof payloads[number]
  state: 'docked' | 'charging' | 'in_flight' | 'maintenance'
  batteryPercent: number
  missionId?: number
}
export interface Answer { status: number, body: Record<string, unknown> | null, message: string | null, retryAfterSeconds: number | null }

const requestTimeoutMs = 30_000
const maxResponseBytes = 64 * 1024

async function readBoundedJson(response: Response): Promise<Record<string, unknown> | null> {
  if (!response.body) return null
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxResponseBytes) {
        await reader.cancel().catch(() => {})
        throw new RangeError('Open Farming response exceeds 64 KiB limit')
      }
      chunks.push(value)
    }
  }
  finally { reader.releaseLock() }
  const merged = Buffer.concat(chunks, total).toString('utf8')
  try {
    const parsed = JSON.parse(merged)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  }
  catch { return null }
}

export function createOpenFarmingClient(options: { url: string, key: string, fetch?: typeof fetch }): OpenFarmingClient {
  const base = new URL(options.url)
  const local = base.hostname === 'localhost' || base.hostname === '127.0.0.1' || base.hostname === '[::1]'
  if (base.protocol !== 'https:' && !(local && base.protocol === 'http:')) throw new Error('Open Farming needs an https address')
  if (base.username || base.password || base.search || base.hash) throw new Error('Open Farming URL must not include credentials, query, or fragment')
  if (base.pathname !== '/') throw new Error('Open Farming URL must not include a path')
  if (!/^[\w-]{32,256}$/.test(options.key)) throw new Error('Invalid drone key')
  const send = options.fetch ?? fetch

  async function post(path: string, body: unknown): Promise<Answer> {
    const { signal, cleanup } = withTimeoutSignal(undefined, requestTimeoutMs)
    let response: Response
    let answer: Record<string, unknown> | null
    try {
      response = await send(new URL(path, base), {
        method: 'POST',
        headers: { 'Accept': 'application/json', 'Authorization': `Bearer ${options.key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        // The key belongs to this address and to no other it might point at.
        redirect: 'error',
        signal,
      })
      answer = await readBoundedJson(response).catch(() => null)
    }
    finally { cleanup() }
    const message = [answer?.message, answer?.error].find(value => typeof value === 'string') as string | undefined
    const rawRetry = response.headers.get('retry-after')
    let wait = Number.NaN
    if (rawRetry !== null && rawRetry.trim() !== '') {
      const trimmed = rawRetry.trim()
      const numeric = Number(trimmed)
      if (Number.isFinite(numeric)) {
        wait = numeric
      }
      else {
        const retryAt = Date.parse(trimmed)
        if (Number.isFinite(retryAt)) wait = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000))
      }
    }
    return { status: response.status, body: answer, message: message ?? null, retryAfterSeconds: Number.isFinite(wait) && wait >= 0 ? wait : null }
  }

  const assertMissionId = (missionId: number) => {
    if (!Number.isSafeInteger(missionId) || missionId < 1) throw new RangeError('Invalid Open Farming mission ID')
  }

  return {
    checkIn: report => post('/api/drones/check-in', {
      ...(report.setupCode ? { setup_code: report.setupCode } : {}),
      serial: report.serial,
      model: report.model,
      payload: report.payload,
      state: report.state,
      battery_percent: report.batteryPercent,
      ...(report.missionId ? { mission_id: report.missionId } : {}),
    }),
    sendTrack: (flight) => {
      assertMissionId(flight.missionId)
      return post(`/api/drones/flights/${flight.missionId}/track`, { started_at: flight.startedAt, points: flight.points })
    },
    sendPicture: async (missionId, sequence, picture) => {
      assertMissionId(missionId)
      if (!Number.isSafeInteger(sequence) || sequence < 1) throw new RangeError('Invalid picture sequence')
      let bytes: Buffer
      try {
        const handle = await open(picture.file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
        try {
          const stat = await handle.stat()
          if (!stat.isFile() || stat.size > recordingLimits.pictureBytes) throw new LocalPictureError('Picture exceeds Open Farming upload size limit')
          bytes = Buffer.alloc(stat.size)
          let offset = 0
          while (offset < stat.size) {
            const { bytesRead } = await handle.read(bytes, offset, stat.size - offset, null)
            if (bytesRead <= 0) break
            offset += bytesRead
          }
          bytes = bytes.subarray(0, offset)
        }
        finally { await handle.close() }
      }
      catch (error) {
        if (error instanceof LocalPictureError) throw error
        const code = (error as NodeJS.ErrnoException | null)?.code
        if (typeof code === 'string' && !unusablePictureCodes.has(code)) throw new LocalReadError(`Cannot read a recorded picture (${code})`)
        throw new LocalPictureError(error instanceof Error ? error.message : 'Unable to read local picture')
      }
      return post(`/api/drones/flights/${missionId}/frames`, {
        sequence,
        offset_seconds: picture.offsetSeconds,
        latitude: picture.latitude,
        longitude: picture.longitude,
        altitude_m: picture.altitudeM,
        jpeg_base64: bytes.toString('base64'),
      })
    },
  }
}

/**
 * The secret this drone made on its first start. Whoever has it can speak as this drone.
 * With `create: false` a missing file is an error, because a new key would belong to no holding.
 */
export function droneKey(path: string, options: { create?: boolean } = {}): string {
  let created = false
  if (!existsSync(path)) {
    if (options.create === false) throw new Error('No drone key at this path. Run openfarming:connect first')
    // Written in full beside its final name, so an interruption cannot leave a broken key there.
    const generated = Buffer.from(`${randomBytes(36).toString('base64url')}\n`, 'utf8')
    const draft = join(dirname(path), `.${basename(path)}.${randomBytes(8).toString('hex')}.tmp`)
    try {
      const wfd = openSync(draft, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600)
      try {
        let written = 0
        while (written < generated.length) {
          const n = writeSync(wfd, generated, written, generated.length - written)
          if (n <= 0) throw new Error('Short write creating drone key')
          written += n
        }
        fsyncSync(wfd)
      }
      finally { closeSync(wfd) }
      linkSync(draft, path)
      created = true
    }
    catch (error) {
      // Another first start won. Its key is the drone's key.
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    finally {
      try { unlinkSync(draft) }
      catch {}
    }
  }
  if (created && process.platform !== 'win32') {
    try {
      const dirFd = openSync(dirname(path), constants.O_RDONLY)
      try { fsyncSync(dirFd) }
      finally { closeSync(dirFd) }
    }
    catch {}
  }
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > 1024) throw new RangeError('Invalid drone key file')
    if (process.platform !== 'win32') {
      if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw new Error('Drone key file must be owned by the current user')
      if ((stat.mode & 0o077) !== 0) throw new Error('Drone key file permissions must restrict group and world access (0600)')
    }
    const buf = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < stat.size) {
      const n = readSync(fd, buf, offset, stat.size - offset, offset)
      if (n <= 0) break
      offset += n
    }
    const key = buf.subarray(0, offset).toString('utf8').trim()
    if (!/^[\w-]{32,256}$/.test(key)) throw new RangeError('Invalid drone key format')
    return key
  }
  finally { closeSync(fd) }
}

/** Eight characters a person can read off a sticker: no I, L, O or U. */
export function createSetupCode(): string {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
  return Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('')
}
