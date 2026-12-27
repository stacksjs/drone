import { Buffer } from 'node:buffer'
import { statfs } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { photoArchiveLimits, visitArchiveLimits, writeCompletedArtifact } from '../../artifacts/completed-directory'
import { pestHash } from '../agriculture/pests'
import { startPiSeriesHealthAsync } from '../agriculture/pi-health'
import { readMissionFile } from '../missions/files'
import { payloadLimits, fullStill } from '../payloads/types'
import { parseJsonSafe } from '../shared/browser-files'
import { collectGarbageIfAvailable } from '../shared/gc'
import { readCaptureSchedule } from './check-captures'
import { fullStillLens } from './full-still'
import { captureSlot, publishCaptureSchedule, slotDirectory } from './scheduled-capture'

type Sample = Awaited<ReturnType<typeof captureSlot>>['timing'] & { startedMs: number, finishedMs: number }

export function surveyThroughput(samples: Sample[], intervalMs: number) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1 || samples.length < 2 || samples.length > visitArchiveLimits.frames)
    throw new RangeError('Invalid bench interval or count')
  let cycleMs = 0, gapMs = 0, cycleSlot = 0, gapSlot = 0
  for (const [i, row] of samples.entries()) {
    const { startedMs, issuedAtMs, capturedAtMs, receivedAtMs, finishedMs, clockUncertaintyMs } = row
    const previous = samples[i - 1]
    if (![startedMs, issuedAtMs, capturedAtMs, receivedAtMs, finishedMs, clockUncertaintyMs].every(Number.isFinite)
      || startedMs < 0 || startedMs > issuedAtMs || issuedAtMs > capturedAtMs || capturedAtMs > receivedAtMs
      || receivedAtMs > finishedMs || finishedMs <= startedMs || clockUncertaintyMs < 0
      || clockUncertaintyMs > payloadLimits.clockUncertaintyMs || previous && (startedMs < previous.finishedMs
        || capturedAtMs - clockUncertaintyMs <= previous.capturedAtMs + previous.clockUncertaintyMs))
      throw new Error('Invalid or ambiguous bench timing')
    const cycle = finishedMs - startedMs
    const gap = previous ? capturedAtMs - previous.capturedAtMs + previous.clockUncertaintyMs + clockUncertaintyMs : 0
    if (cycle > cycleMs) { cycleMs = cycle; cycleSlot = i + 1 }
    if (gap > gapMs) { gapMs = gap; gapSlot = i + 1 }
  }
  const marginMs = intervalMs - Math.max(cycleMs, gapMs)
  return { intervalMs, worstCycleMs: cycleMs, cycleSlot, worstExposureGapUpperMs: gapMs, gapEndingSlot: gapSlot,
    marginMs, withinInterval: marginMs >= 0, elapsedMs: samples.at(-1)!.finishedMs - samples[0]!.startedMs }
}

// Include a receipt and filesystem overhead in addition to the five archived members.
async function requireSpace(path: string, remaining: number, lensBytes: number) {
  const { bavail, bsize, frsize } = await statfs(path)
  const blockSize = frsize || bsize
  const frameBytes = fullStill.maxImageBytes + photoArchiveLimits.single + lensBytes + 3 * 65536 + 10 * blockSize
  const free = bavail * blockSize
  if (!Number.isFinite(free) || free < visitArchiveLimits.reserve + remaining * frameBytes)
    throw new RangeError('Insufficient space for full still bench')
}

export async function benchPlan(schedule: string, digest: string, flight: string, count: string) {
  const plan = await readCaptureSchedule(schedule, digest)
  if (!plan.surveyText || !/^[1-9][0-9]{0,2}$/.test(flight) || !/^[1-9][0-9]{0,2}$/.test(count))
    throw new TypeError('Supply a field survey, a flight and a frame count')
  const survey = parseJsonSafe(plan.surveyText, () => { throw new TypeError('Invalid field survey JSON') }) as { nominalIntervalMs?: unknown } | null
  const interval = survey?.nominalIntervalMs
  const counts: number[] = []
  for (const entry of plan.slots) {
    if (entry.flight > counts.length + 1 || entry.directory !== slotDirectory(entry.flight, entry.slot))
      throw new TypeError('Expected contiguous survey slots')
    counts[entry.flight - 1] = entry.slot
  }
  const planned = counts[Number(flight) - 1], frames = Number(count)
  if (!planned || frames < 2 || frames > planned || typeof interval !== 'number' || !Number.isSafeInteger(interval) || interval < 1)
    throw new RangeError('Expected at least two frames within one planned flight')
  return { plan, counts, planned, frames, interval, surveyText: plan.surveyText }
}

export function benchConcerns(timing: ReturnType<typeof surveyThroughput>, frames: number, planned: number,
  health?: { reviewRequired: boolean }) {
  const concerns = []
  if (!timing.withinInterval) concerns.push('interval-exceeded')
  if (frames !== planned) concerns.push('short-batch')
  if (!health) concerns.push('no-pi-readings')
  else if (health.reviewRequired) concerns.push('firmware-history')
  return concerns
}

// One Bun process, a new camera session per slot and no automatic retry.
// All camera timestamps are mapped back to this process's performance clock.
export async function benchSurvey(schedule: string, digest: string, flight: string, count: string, output: string,
  project?: string, piHealth = false) {
  const root = resolve(output)
  const { plan, counts, planned, frames, interval, surveyText } = await benchPlan(schedule, digest, flight, count)
  const lens = await readMissionFile(join(dirname(resolve(schedule)), 'lens.json'), { preserveBom: true, maxBytes: 512 * 1024 })
  if (pestHash(lens) !== plan.calibrationSha256) throw new Error('Unexpected bench lens')
  const lensBytes = Buffer.byteLength(lens)
  await requireSpace(dirname(root), frames, lensBytes)
  const monitor = piHealth ? await startPiSeriesHealthAsync() : undefined
  const copy = await publishCaptureSchedule(lens, 1, counts, root, surveyText)
  // Only reuse the pixel lookup. Every slot rereads the lens and verifies
  // its digest, acquires a fresh scene and writes all five original files.
  const lensFor = fullStillLens()
  const observations = []
  await monitor?.sample(0)
  for (let i = 1; i <= frames; i++) {
    const startedMs = performance.now()
    await requireSpace(root, frames - i + 1, lensBytes)
    const result = await captureSlot(join(root, 'schedule.json'), copy.scheduleSha256, flight, String(i), project, undefined, lensFor)
    collectGarbageIfAvailable()
    await monitor?.sample(i)
    observations.push({ ...result.timing, startedMs, finishedMs: performance.now(),
      slot: i, requestId: result.requestId, manifestSha256: result.manifestSha256 })
  }
  const timing = surveyThroughput(observations, interval)
  const health = monitor?.finish(frames)
  const concerns = benchConcerns(timing, frames, planned, health)
  const summary = { kind: 'full-still-bench-v1', sourceScheduleSha256: digest, benchScheduleSha256: copy.scheduleSha256,
    surveySha256: plan.surveySha256, flight: Number(flight), planned, frames, timing, concerns,
    cadenceVerified: false, physicalFlightEnabled: false, georeferenced: false }
  const manifest = JSON.stringify({ ...summary, observations, health }) + '\n'
  const files = await writeCompletedArtifact(join(root, 'timing'), [], manifest)
  return { ...summary, ...files, manifestSha256: pestHash(manifest) }
}
