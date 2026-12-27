import { randomBytes, randomInt } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import type { FlightRecording } from './recorder'
import { withTimeoutSignal } from '../shared/browser-files'
import { recordingLimits } from './recorder'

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
    const wait = rawRetry !== null && rawRetry.trim() !== '' ? Number(rawRetry) : Number.NaN
    return { status: response.status, body: answer, message: message ?? null, retryAfterSeconds: Number.isFinite(wait) && wait >= 0 ? wait : null }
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
    sendTrack: flight => post(`/api/drones/flights/${flight.missionId}/track`, { started_at: flight.startedAt, points: flight.points }),
    sendPicture: async (missionId, sequence, picture) => {
      const handle = await open(picture.file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
      let bytes: Buffer
      try {
        const stat = await handle.stat()
        if (!stat.isFile() || stat.size > recordingLimits.pictureBytes) throw new RangeError('Picture exceeds Open Farming upload size limit')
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

/** The secret this drone made on its first start. Whoever has it can speak as this drone. */
export function droneKey(path: string): string {
  try {
    writeFileSync(path, `${randomBytes(36).toString('base64url')}\n`, { mode: 0o600, flag: 'wx' })
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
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
    const read = readSync(fd, buf, 0, stat.size, 0)
    return buf.subarray(0, read).toString('utf8').trim()
  }
  finally { closeSync(fd) }
}

/** Eight characters a person can read off a sticker: no I, L, O or U. */
export function createSetupCode(): string {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
  return Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('')
}
