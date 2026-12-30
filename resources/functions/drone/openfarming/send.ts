import type { Answer, OpenFarmingClient } from './client'
import { LocalPictureError, LocalReadError } from './client'
import { constants } from 'node:fs'
import { access, open, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { IncompleteFlightMetadataError, readRecordingAsync, recordedFlightsAsync } from './recorder'

/** A recording without an end that nobody wrote to for this long was cut off by a power loss. */
const cutOffAfterMs = 120_000
/** A flight the server does not know, or that never counts as flown, is given up after this. */
const giveUpAfterMs = 7 * 86_400_000
const maximumWaits = 5

export interface SendReport {
  sent: number[]
  /** Kept on disk for the next attempt. */
  waiting: number[]
  /** Refused for good and deleted. */
  dropped: number[]
  pictures: number
  /** Why sending stopped before the end, or null. */
  stopped: string | null
}

type Outcome = 'done' | 'refused' | 'later' | { stop: string }

function outcome(answer: Answer): Outcome {
  // 409: that number already holds a picture. A second one is not going to replace it.
  if (answer.status >= 200 && answer.status < 300 || answer.status === 409) return 'done'
  if (answer.status === 401 || answer.status === 403) return { stop: answer.message ?? 'This drone is not connected to a holding' }
  if (answer.status === 404) return 'later'
  if (answer.status === 400 || answer.status === 413 || answer.status === 422) return 'refused'
  return { stop: `Open Farming answered ${answer.status}` }
}

/**
 * Send every finished recording under `root`, the oldest first, and delete
 * each once it has arrived. It can be stopped and started at any time: what
 * was sent is marked, and sending something twice changes nothing.
 */
const localPictureCodes = new Set(['ENOENT', 'ELOOP', 'ENOTDIR', 'EISDIR', 'EACCES'])
function isLocalPictureError(error: unknown): boolean {
  if (error instanceof LocalPictureError || error instanceof RangeError) return true
  const code = (error as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' && localPictureCodes.has(code)
}

export async function sendRecordings(root: string, client: OpenFarmingClient, options: { now?: () => number, wait?: (ms: number) => Promise<unknown> } = {}): Promise<SendReport> {
  const now = options.now ?? Date.now
  const wait = options.wait ?? delay
  const report: SendReport = { sent: [], waiting: [], dropped: [], pictures: 0, stopped: null }

  async function attempt(request: () => Promise<Answer>, treatLocalErrorsAsRefused = false): Promise<Outcome> {
    for (let waits = 0; ; waits++) {
      let answer: Answer
      try { answer = await request() }
      catch (error) {
        if (treatLocalErrorsAsRefused && isLocalPictureError(error)) return 'refused'
        return { stop: error instanceof LocalReadError ? error.message : 'No connection to Open Farming' }
      }
      if (answer.status !== 429 || waits >= maximumWaits) return outcome(answer)
      const waitSeconds = typeof answer.retryAfterSeconds === 'number' && Number.isFinite(answer.retryAfterSeconds) && answer.retryAfterSeconds > 0
        ? Math.min(60, answer.retryAfterSeconds)
        : 10
      await wait(waitSeconds * 1000)
    }
  }

  async function exists(filePath: string): Promise<boolean> {
    try { await access(filePath); return true }
    catch { return false }
  }

  for (const directory of await recordedFlightsAsync(root)) {
    let flight: Awaited<ReturnType<typeof readRecordingAsync>>
    try { flight = await readRecordingAsync(directory) }
    catch (error) {
      const match = /^flight-([1-9]\d{0,15})$/.exec(basename(directory))
      const parsedId = match ? Number(match[1]) : Number.NaN
      const trackBytes = await stat(join(directory, 'track.jsonl')).then(info => info.size, (failure: NodeJS.ErrnoException) => failure.code === 'ENOENT' ? 0 : null)
      if (error instanceof IncompleteFlightMetadataError && trackBytes === 0) {
        // Cut off before the first position. There is nothing in it to send.
        const info = await stat(directory).catch(() => null)
        if (info && now() - info.mtimeMs > cutOffAfterMs) await rm(directory, { recursive: true, force: true })
      }
      // Anything else still holds a flight: a track without its metadata, an oversized file or a passing I/O error.
      else if (Number.isSafeInteger(parsedId)) { report.waiting.push(parsedId) }
      continue
    }
    const id = flight.missionId
    if (report.stopped) { report.waiting.push(id); continue }
    const track = join(directory, 'track.jsonl')
    const dirStat = await stat(directory)
    const trackStat = await stat(track).catch(() => null)
    const touched = Math.max(dirStat.mtimeMs, trackStat?.mtimeMs ?? 0)
    if (!flight.ended && now() - touched < cutOffAfterMs) { report.waiting.push(id); continue }
    if (!flight.ended) await writeMarker(join(directory, 'ended'))

    const drop = async () => { await rm(directory, { recursive: true, force: true }); report.dropped.push(id) }
    if (flight.points.length < 2) { await drop(); continue }
    const result = await attempt(() => client.sendTrack(flight))
    if (typeof result === 'object') { report.stopped = result.stop; report.waiting.push(id); continue }
    if (result === 'refused') { await drop(); continue }
    if (result === 'later') {
      const startedMs = Date.parse(flight.startedAt)
      if (!Number.isFinite(startedMs) || now() - startedMs > giveUpAfterMs) await drop()
      else report.waiting.push(id)
      continue
    }

    for (const [index, picture] of flight.pictures.entries()) {
      // Marked, not deleted: the number of every other picture depends on this one.
      if (await exists(`${picture.file}.sent`)) continue
      const step = await attempt(() => client.sendPicture(id, index + 1, picture), true)
      if (typeof step === 'object') { report.stopped = step.stop; break }
      if (step === 'later') { report.stopped = `Flight ${id} is no longer known`; break }
      await writeMarker(`${picture.file}.sent`)
      if (step === 'done') report.pictures++
    }
    if (report.stopped) { report.waiting.push(id); continue }
    await rm(directory, { recursive: true, force: true })
    report.sent.push(id)
  }
  return report
}

async function writeMarker(path: string): Promise<void> {
  try {
    const handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600)
    await handle.close()
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}
