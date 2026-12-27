import { lstat, opendir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { pestHash } from '../agriculture/pests'
import { readMissionFile } from '../missions/files'
import { parseJsonSafe } from '../shared/browser-files'
import { collectGarbageIfAvailable } from '../shared/gc'
import { isPlainRecord } from '../shared/plain-data'
import { verifySeriesHealth } from './bench-series'
import { benchConcerns, benchPlan, surveyThroughput } from './bench-survey'
import { matchesScheduledSession, readCaptureSchedule } from './check-captures'
import { fullStillLens, verifyFullStill } from './full-still'
import { slotDirectory } from './scheduled-capture'

function invalidSurveyBench(): never {
  throw new TypeError('Inconsistent full still bench evidence')
}

function check(value: unknown): asserts value {
  if (!value) invalidSurveyBench()
}

async function expectEntries(dir: string, required: ReadonlyMap<string, 'file' | 'dir'>, optional: ReadonlyMap<string, 'file' | 'dir'> = new Map()) {
  const seen = new Set<string>()
  const handle = await opendir(dir)
  for await (const entry of handle) {
    if (entry.isSymbolicLink()) invalidSurveyBench()
    const expected = required.get(entry.name) ?? optional.get(entry.name)
    if (!expected || seen.has(entry.name)) invalidSurveyBench()
    if (expected === 'file' ? !entry.isFile() : !entry.isDirectory()) invalidSurveyBench()
    seen.add(entry.name)
  }
  for (const name of required.keys()) {
    if (!seen.has(name)) invalidSurveyBench()
  }
}

// Both digests come from outside the transferred files. Receipt paths are
// Pi-local, so use the pinned observation hashes and relative slot names.
export async function verifySurveyBench(schedule: string, sourceDigest: string, directory: string, digest: string) {
  const root = resolve(directory)
  const timingDir = join(root, 'timing')
  const rootBefore = await lstat(root), timingBefore = await lstat(timingDir)
  check(!rootBefore.isSymbolicLink() && rootBefore.isDirectory() && !timingBefore.isSymbolicLink() && timingBefore.isDirectory())
  await expectEntries(timingDir, new Map([['manifest.json', 'file']]))
  const text = await readMissionFile(join(root, 'timing/manifest.json'), { maxBytes: 1024 * 1024, preserveBom: true })
  check(pestHash(text) === digest)
  const parsedReport = parseJsonSafe(text, invalidSurveyBench)
  check(isPlainRecord(parsedReport))
  const report = parsedReport as Record<string, any>
  const { flight, health, observations, benchScheduleSha256 } = report
  check(Number.isSafeInteger(flight) && Array.isArray(observations) && benchScheduleSha256 !== sourceDigest)
  const { plan, frames, planned, interval } = await benchPlan(schedule, sourceDigest, String(flight), String(observations.length))
  const requiredRoot = new Map<string, 'file' | 'dir'>([
    ['schedule.json', 'file'],
    ['lens.json', 'file'],
    ['survey.geojson', 'file'],
    ['manifest.json', 'file'],
    ['timing', 'dir'],
  ])
  const optionalRoot = new Map<string, 'file' | 'dir'>()
  for (let slot = 1; slot <= frames; slot++) {
    const name = slotDirectory(flight, slot)
    requiredRoot.set(name, 'dir')
    optionalRoot.set(name + '.receipt.json', 'file')
  }
  await expectEntries(root, requiredRoot, optionalRoot)
  const copy = await readCaptureSchedule(join(root, 'schedule.json'), benchScheduleSha256)
  check(copy.surveySha256 === plan.surveySha256 && isDeepStrictEqual(copy.slots, plan.slots))
  const lens = await readMissionFile(join(root, 'lens.json'), { maxBytes: 512 * 1024, preserveBom: true })
  check(pestHash(lens) === plan.calibrationSha256)
  if (health !== undefined) {
    check(isPlainRecord(health) && health.kind === 'pi5-series-snapshots-v2')
    verifySeriesHealth(health as Parameters<typeof verifySeriesHealth>[0], frames)
  }
  const timing = surveyThroughput(observations, interval)
  const concerns = benchConcerns(timing, frames, planned, health as Parameters<typeof benchConcerns>[3])
  const summary = { kind: 'full-still-bench-v1', sourceScheduleSha256: sourceDigest, benchScheduleSha256,
    surveySha256: plan.surveySha256, flight, planned, frames, timing, concerns,
    cadenceVerified: false, physicalFlightEnabled: false, georeferenced: false }
  check(isDeepStrictEqual(report, { ...summary, observations, ...(health === undefined ? {} : { health }) }))
  const lensFor = fullStillLens()
  const slotEntries = new Map<string, 'file' | 'dir'>([
    ['capture.jpg', 'file'],
    ['capture.json', 'file'],
    ['corrected', 'dir'],
  ])
  const correctedEntries = new Map<string, 'file' | 'dir'>([
    ['image.png', 'file'],
    ['calibration.json', 'file'],
    ['manifest.json', 'file'],
  ])
  for (let slot = 1; slot <= frames; slot++) {
    const row = observations[slot - 1]
    check(isPlainRecord(row))
    const name = slotDirectory(flight, slot)
    const slotDir = join(root, name), slotCorrDir = join(slotDir, 'corrected')
    const slotBefore = await lstat(slotDir), slotCorrBefore = await lstat(slotCorrDir)
    check(!slotBefore.isSymbolicLink() && slotBefore.isDirectory() && !slotCorrBefore.isSymbolicLink() && slotCorrBefore.isDirectory())
    await expectEntries(slotDir, slotEntries)
    await expectEntries(slotCorrDir, correctedEntries)
    const { manifestSha256, startedMs, finishedMs } = row
    const replay = await verifyFullStill(root, { directory: name, manifestSha256: manifestSha256 as string }, lensFor)
    const slotAfter = await lstat(slotDir), slotCorrAfter = await lstat(slotCorrDir)
    check(!slotAfter.isSymbolicLink() && slotAfter.isDirectory() && slotAfter.dev === slotBefore.dev && slotAfter.ino === slotBefore.ino
      && !slotCorrAfter.isSymbolicLink() && slotCorrAfter.isDirectory() && slotCorrAfter.dev === slotCorrBefore.dev && slotCorrAfter.ino === slotCorrBefore.ino)
    check(matchesScheduledSession(replay.sessionId, benchScheduleSha256, name)
      && replay.metadata.calibrationSha256 === plan.calibrationSha256
      && isDeepStrictEqual(row, { ...replay.timing, startedMs, finishedMs, slot, manifestSha256, requestId: replay.metadata.requestId }))
    collectGarbageIfAvailable()
  }
  const rootAfter = await lstat(root), timingAfter = await lstat(timingDir)
  check(!rootAfter.isSymbolicLink() && rootAfter.isDirectory() && rootAfter.dev === rootBefore.dev && rootAfter.ino === rootBefore.ino
    && !timingAfter.isSymbolicLink() && timingAfter.isDirectory() && timingAfter.dev === timingBefore.dev && timingAfter.ino === timingBefore.ino)
  return { ...summary, manifestSha256: digest, replayedFrames: frames }
}
