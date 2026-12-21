import { lstat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { id, int, record } from '../agriculture/patrol-input'
import { pestHash } from '../agriculture/pests'
import { readMissionFile } from '../missions/files'
import { readFullStill } from './full-still'
import { archiveCheckedFrames } from './visit-archive'

function check(value: unknown): asserts value {
  if (!value) throw new TypeError('Invalid capture schedule or receipt')
}

function hash(value: unknown) {
  check(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))
  return value
}

// Flight and slot are operator labels. The camera does not establish a pose.
export function captureSchedule(text: string, digest: string) {
  check(pestHash(text) === hash(digest))
  const schedule = record(JSON.parse(text), 'profile calibrationSha256 flights')
  check(schedule.profile === 'imx500-schedule-v1' && Array.isArray(schedule.flights) && schedule.flights.length > 0)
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
  return { calibrationSha256, slots }
}

async function exists(path: string) {
  try { await lstat(path); return true }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

// Inspect on the original host. Never follow any path printed in a receipt.
async function inspect(root: string, directory: string, calibration: string) {
  const target = join(root, directory), path = target + '.receipt.json'
  if (!await exists(path)) return { status: await exists(target) ? 'no-receipt' : 'absent' } as const
  const receipt = JSON.parse(await readMissionFile(path, { maxBytes: 65536, preserveBom: true }))
  const manifestSha256 = hash(receipt.corrected.manifestSha256)
  if (!await exists(target)) return { status: 'no-directory' } as const
  const { capture, saved, sourceBytes } = await readFullStill(root, { directory, manifestSha256 })
  record(saved, 'profile width height masked georeferenced physicalAccuracyVerified requestId jpegSha256 captureSha256 calibrationSha256 report imageSha256')
  const corrected = join(target, 'corrected')
  check(isDeepStrictEqual(receipt, {
    directory: target, image: join(target, 'capture.jpg'), manifest: join(target, 'capture.json'), sha256: capture.sha256,
    corrected: { directory: corrected, manifest: join(corrected, 'manifest.json'), manifestSha256,
      image: join(corrected, 'image.png'), ...saved },
  }))
  if (saved.calibrationSha256 !== calibration) return { status: 'wrong-calibration' } as const
  return { status: 'verified', requestId: capture.requestId, manifestSha256, sourceBytes } as const
}

export async function checkCaptures(path: string, digest: string, destination?: string) {
  const root = dirname(resolve(path))
  const schedule = captureSchedule(await readMissionFile(path, { maxBytes: 1024 * 1024, preserveBom: true }), digest)
  const rows = [], requests = new Set<string>(), repeated = new Set<string>()
  let bytes = 0
  for (const slot of schedule.slots) {
    const result = await inspect(root, slot.directory, schedule.calibrationSha256).catch(() => ({ status: 'invalid' as const }))
    if (result.status === 'verified') {
      if (requests.has(result.requestId)) repeated.add(result.requestId)
      requests.add(result.requestId)
      bytes += result.sourceBytes
    }
    rows.push({ ...slot, ...result })
    if (result.status === 'invalid' || result.status === 'wrong-calibration' || bytes >= 16 * 1024 * 1024 || rows.length % 16 === 0) {
      Bun.gc(true)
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
  return { kind: 'imx500-capture-check-v1', scheduleSha256: digest, expected: rows.length, verified: frames.length,
    complete, problems, archive, correctionReplayed: false, registrationAllowed: false, physicalFlightEnabled: false }
}
