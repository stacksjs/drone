import { lstat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { id, int, record } from '../agriculture/patrol-input'
import { pestHash } from '../agriculture/pests'
import { readMissionFile } from '../missions/files'
import { parseJsonSafe } from '../shared/browser-files'
import { collectGarbageIfAvailable } from '../shared/gc'
import { isPlainRecord } from '../shared/plain-data'
import { fullStillLens, readFullStill } from './full-still'
import { archiveCheckedFrames, verifiedVisitIndex } from './visit-archive'

function invalidCapture(): never {
  throw new TypeError('Invalid capture schedule or receipt')
}

function check(value: unknown): asserts value {
  if (!value) invalidCapture()
}

function hash(value: unknown) {
  check(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))
  return value
}

const visitIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
export function slotPrefix(digest: string, directory: string) {
  return 'scheduled-' + pestHash(digest + '/' + directory) + '-'
}

export function matchesScheduledSession(session: string, digest: string, directory: string) {
  const prefix = slotPrefix(digest, directory)
  return session.startsWith(prefix) && visitIdPattern.test(session.slice(prefix.length))
}

// Flight and slot are operator labels. The camera does not establish a pose.
export function captureSchedule(text: string, digest: string) {
  check(pestHash(text) === hash(digest))
  const input = parseJsonSafe(text, invalidCapture)
  check(isPlainRecord(input))
  const survey = input.profile === 'imx500-schedule-v3'
  const bound = survey || input.profile === 'imx500-schedule-v2'
  const schedule = record(input, survey ? 'profile visitId calibrationSha256 flights surveySha256' : bound ? 'profile visitId calibrationSha256 flights' : 'profile calibrationSha256 flights')
  if (bound) check(typeof schedule.visitId === 'string' && visitIdPattern.test(schedule.visitId))
  check((bound || schedule.profile === 'imx500-schedule-v1') && Array.isArray(schedule.flights) && schedule.flights.length > 0)
  const calibrationSha256 = hash(schedule.calibrationSha256)
  const names = new Set<string>()
  let previous = 0
  const slots = schedule.flights.flatMap(value => {
    const item = record(value, 'flight directories')
    const flight = int(item.flight, previous + 1, 640)
    previous = flight
    check(Array.isArray(item.directories) && item.directories.length > 0 && item.directories.length + names.size <= 640)
    return item.directories.map((name, index) => {
      const directory = id(name)
      check(!names.has(directory))
      names.add(directory)
      return { flight, slot: index + 1, directory }
    })
  })
  return { calibrationSha256, slots, bound, surveySha256: survey ? hash(schedule.surveySha256) : undefined }
}

export async function readCaptureSchedule(path: string, digest: string) {
  const plan = captureSchedule(await readMissionFile(path, { maxBytes: 1024 * 1024, preserveBom: true }), digest)
  let surveyText: string | undefined
  if (plan.surveySha256) {
    const text = await readMissionFile(join(dirname(resolve(path)), 'survey.geojson'), { maxBytes: 1024 * 1024, preserveBom: true })
    check(pestHash(text) === plan.surveySha256)
    surveyText = text
    const survey = parseJsonSafe(text, invalidCapture)
    check(isPlainRecord(survey) && survey.type === 'FeatureCollection' && survey.evidence === 'planned-only' && survey.physicalFlightEnabled === false
      && survey.calibrationSha256 === plan.calibrationSha256 && Array.isArray(survey.features) && survey.features.length === plan.slots.length)
    for (const [index, slot] of plan.slots.entries()) {
      const feature = survey.features[index]
      check(isPlainRecord(feature) && isPlainRecord(feature.properties))
      const row = feature.properties
      check(row.flight === slot.flight && row.slot === slot.slot && row.directory === slot.directory)
    }
  }
  return { ...plan, surveyText }
}

async function exists(path: string) {
  try { await lstat(path); return true }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

// Inspect on the original host. Never follow any path printed in a receipt.
async function inspect(root: string, directory: string, calibration: string, lens: ReturnType<typeof fullStillLens>, scheduleDigest?: string) {
  const target = join(root, directory), path = target + '.receipt.json'
  if (!await exists(path)) return { status: await exists(target) ? 'no-receipt' : 'absent' } as const
  const text = await readMissionFile(path, { maxBytes: 65536, preserveBom: true })
  if (!text && scheduleDigest) return { status: 'uncertain' } as const
  const receipt = parseJsonSafe(text, invalidCapture)
  check(isPlainRecord(receipt) && isPlainRecord(receipt.corrected))
  const manifestSha256 = hash(receipt.corrected.manifestSha256)
  if (!await exists(target)) return { status: 'no-directory' } as const
  const { capture, saved, sourceBytes } = await readFullStill(root, { directory, manifestSha256 }, lens)
  record(saved, 'profile width height masked georeferenced physicalAccuracyVerified requestId jpegSha256 captureSha256 calibrationSha256 report imageSha256')
  const corrected = join(target, 'corrected')
  check(isDeepStrictEqual(receipt, {
    directory: target, image: join(target, 'capture.jpg'), manifest: join(target, 'capture.json'), sha256: capture.sha256,
    corrected: { directory: corrected, manifest: join(corrected, 'manifest.json'), manifestSha256,
      image: join(corrected, 'image.png'), ...saved },
  }))
  if (saved.calibrationSha256 !== calibration) return { status: 'wrong-calibration' } as const
  const session = capture.camera.sessionId
  if (scheduleDigest ? !matchesScheduledSession(session, scheduleDigest, directory) : session.startsWith('scheduled-'))
    return { status: 'wrong-slot' } as const
  return { status: 'verified', requestId: capture.requestId, manifestSha256, sourceBytes } as const
}

export async function checkCaptures(path: string, digest: string, destination?: string) {
  const root = dirname(resolve(path))
  const schedule = await readCaptureSchedule(path, digest)
  const rows = [], requests = new Set<string>(), repeated = new Set<string>(), lens = fullStillLens()
  let bytes = 0
  for (const slot of schedule.slots) {
    const result = await inspect(root, slot.directory, schedule.calibrationSha256, lens, schedule.bound ? digest : undefined).catch(() => ({ status: 'invalid' as const }))
    if (result.status === 'verified') {
      if (requests.has(result.requestId)) repeated.add(result.requestId)
      requests.add(result.requestId)
      bytes += result.sourceBytes
    }
    rows.push({ ...slot, ...result })
    if (result.status === 'invalid' || result.status === 'wrong-calibration' || result.status === 'wrong-slot' || bytes >= 16 * 1024 * 1024 || rows.length % 16 === 0) {
      collectGarbageIfAvailable()
      bytes = 0
    }
  }
  const frames = [], problems = []
  for (const row of rows) {
    const { flight, slot, directory } = row
    if (row.status !== 'verified' || repeated.has(row.requestId))
      problems.push({ flight, slot, directory, status: row.status === 'verified' ? 'duplicate-request' : row.status })
    else frames.push({ directory, manifestSha256: row.manifestSha256 })
  }
  const complete = !problems.length
  const archive = complete && destination !== undefined ? await archiveCheckedFrames(root, frames, destination) : null
  return { kind: 'imx500-capture-check-v1', scheduleSha256: digest, scheduledSessions: schedule.bound, surveySha256: schedule.surveySha256, expected: rows.length, verified: frames.length,
    complete, problems, archive, correctionReplayed: false, registrationAllowed: false, physicalFlightEnabled: false }
}

// Verify the complete visit after transfer without depending on source paths.
export async function verifyScheduledVisit(directory: string, manifest: string, path: string, digest: string) {
  const plan = await readCaptureSchedule(path, digest)
  check(plan.bound)
  const { receipt, frames } = await verifiedVisitIndex(directory, manifest)
  check(frames.length === plan.slots.length)
  for (const [i, frame] of frames.entries()) {
    check(frame.directory === plan.slots[i]!.directory && frame.calibrationSha256 === plan.calibrationSha256)
    check(frame.requestId.endsWith(':1') && matchesScheduledSession(frame.requestId.slice(0, -2), digest, frame.directory))
  }
  return { ...receipt, scheduledSessions: true, scheduleSha256: digest, surveySha256: plan.surveySha256 }
}
