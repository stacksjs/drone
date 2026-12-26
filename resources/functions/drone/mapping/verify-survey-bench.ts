import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { pestHash } from '../agriculture/pests'
import { readMissionFile } from '../missions/files'
import { verifySeriesHealth } from './bench-series'
import { benchConcerns, benchPlan, surveyThroughput } from './bench-survey'
import { matchesScheduledSession, readCaptureSchedule } from './check-captures'
import { fullStillLens, verifyFullStill } from './full-still'
import { slotDirectory } from './scheduled-capture'

function check(value: unknown): asserts value {
  if (!value) throw new TypeError('Inconsistent full still bench evidence')
}

// Both digests come from outside the transferred files. Receipt paths are
// Pi-local, so use the pinned observation hashes and relative slot names.
export async function verifySurveyBench(schedule: string, sourceDigest: string, directory: string, digest: string) {
  const root = resolve(directory)
  const text = await readMissionFile(join(root, 'timing/manifest.json'), { maxBytes: 1024 * 1024, preserveBom: true })
  check(pestHash(text) === digest)
  const report = JSON.parse(text)
  const { flight, health, observations, benchScheduleSha256 } = report
  check(Number.isSafeInteger(flight) && Array.isArray(observations) && benchScheduleSha256 !== sourceDigest)
  const { plan, frames, planned, interval } = await benchPlan(schedule, sourceDigest, String(flight), String(observations.length))
  const copy = await readCaptureSchedule(join(root, 'schedule.json'), benchScheduleSha256)
  check(copy.surveySha256 === plan.surveySha256 && isDeepStrictEqual(copy.slots, plan.slots))
  const lens = await readMissionFile(join(root, 'lens.json'), { maxBytes: 512 * 1024, preserveBom: true })
  check(pestHash(lens) === plan.calibrationSha256)
  if (health !== undefined) {
    check(health.kind === 'pi5-series-snapshots-v2')
    verifySeriesHealth(health, frames)
  }
  const timing = surveyThroughput(observations, interval)
  const concerns = benchConcerns(timing, frames, planned, health)
  const summary = { kind: 'full-still-bench-v1', sourceScheduleSha256: sourceDigest, benchScheduleSha256,
    surveySha256: plan.surveySha256, flight, planned, frames, timing, concerns,
    cadenceVerified: false, physicalFlightEnabled: false, georeferenced: false }
  check(isDeepStrictEqual(report, { ...summary, observations, ...(health === undefined ? {} : { health }) }))
  const lensFor = fullStillLens()
  for (let slot = 1; slot <= frames; slot++) {
    const row = observations[slot - 1]
    const name = slotDirectory(flight, slot)
    const { manifestSha256, startedMs, finishedMs } = row
    const replay = await verifyFullStill(root, { directory: name, manifestSha256 }, lensFor)
    check(matchesScheduledSession(replay.sessionId, benchScheduleSha256, name)
      && replay.metadata.calibrationSha256 === plan.calibrationSha256
      && isDeepStrictEqual(row, { ...replay.timing, startedMs, finishedMs, slot, manifestSha256, requestId: replay.metadata.requestId }))
    if (typeof Bun !== 'undefined' && typeof Bun.gc === 'function') Bun.gc(true)
  }
  return { ...summary, manifestSha256: digest, replayedFrames: frames }
}
