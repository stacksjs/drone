import type { Answer, OpenFarmingClient } from './client'
import { existsSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { readRecording, recordedFlights } from './recorder'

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
export async function sendRecordings(root: string, client: OpenFarmingClient, options: { now?: () => number, wait?: (ms: number) => Promise<unknown> } = {}): Promise<SendReport> {
  const now = options.now ?? Date.now
  const wait = options.wait ?? delay
  const report: SendReport = { sent: [], waiting: [], dropped: [], pictures: 0, stopped: null }

  async function attempt(request: () => Promise<Answer>): Promise<Outcome> {
    for (let waits = 0; ; waits++) {
      let answer: Answer
      try { answer = await request() }
      catch { return { stop: 'No connection to Open Farming' } }
      if (answer.status !== 429 || waits >= maximumWaits) return outcome(answer)
      const waitSeconds = typeof answer.retryAfterSeconds === 'number' && Number.isFinite(answer.retryAfterSeconds) && answer.retryAfterSeconds > 0
        ? Math.min(60, answer.retryAfterSeconds)
        : 10
      await wait(waitSeconds * 1000)
    }
  }

  for (const directory of recordedFlights(root)) {
    let flight: ReturnType<typeof readRecording>
    try { flight = readRecording(directory) }
    catch {
      // Cut off before its first line was written. There is nothing in it to send.
      if (now() - statSync(directory).mtimeMs > cutOffAfterMs) rmSync(directory, { recursive: true, force: true })
      continue
    }
    const id = flight.missionId
    if (report.stopped) { report.waiting.push(id); continue }
    const track = join(directory, 'track.jsonl')
    const touched = Math.max(statSync(directory).mtimeMs, existsSync(track) ? statSync(track).mtimeMs : 0)
    if (!flight.ended && now() - touched < cutOffAfterMs) { report.waiting.push(id); continue }
    if (!flight.ended) writeFileSync(join(directory, 'ended'), '', { mode: 0o600 })

    const drop = () => { rmSync(directory, { recursive: true, force: true }); report.dropped.push(id) }
    if (flight.points.length < 2) { drop(); continue }
    const result = await attempt(() => client.sendTrack(flight))
    if (typeof result === 'object') { report.stopped = result.stop; report.waiting.push(id); continue }
    if (result === 'refused') { drop(); continue }
    if (result === 'later') {
      const startedMs = Date.parse(flight.startedAt)
      if (!Number.isFinite(startedMs) || now() - startedMs > giveUpAfterMs) drop()
      else report.waiting.push(id)
      continue
    }

    for (const [index, picture] of flight.pictures.entries()) {
      // Marked, not deleted: the number of every other picture depends on this one.
      if (existsSync(`${picture.file}.sent`)) continue
      const step = await attempt(() => client.sendPicture(id, index + 1, picture))
      if (typeof step === 'object') { report.stopped = step.stop; break }
      if (step === 'later') { report.stopped = `Flight ${id} is no longer known`; break }
      writeFileSync(`${picture.file}.sent`, '', { mode: 0o600 })
      if (step === 'done') report.pictures++
    }
    if (report.stopped) { report.waiting.push(id); continue }
    rmSync(directory, { recursive: true, force: true })
    report.sent.push(id)
  }
  return report
}
