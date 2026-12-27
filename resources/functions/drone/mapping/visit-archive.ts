import { lstat, opendir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { writeVisitArchive } from '../../artifacts/completed-directory'
import { pestHash } from '../agriculture/pests'
import { readMissionFile } from '../missions/files'
import { parseJsonSafe } from '../shared/browser-files'
import { collectGarbageIfAvailable } from '../shared/gc'
import { isPlainRecord } from '../shared/plain-data'
import { fullStillLens, readFullStill } from './full-still'
import { archiveVisitPlan } from './marker-visit'

function invalidArchive(): never {
  throw new TypeError('Invalid full still archive')
}

function check(ok: unknown): asserts ok {
  if (!ok) invalidArchive()
}

async function inspect(root: string, frame: ReturnType<typeof archiveVisitPlan>[number], lens: ReturnType<typeof fullStillLens>) {
  const { capture, saved, sourceBytes, members, jpeg, png } = await readFullStill(root, frame, lens)
  return { directory: frame.directory, requestId: capture.requestId, calibrationSha256: String(saved.calibrationSha256),
    masked: Number(saved.masked), jpegBytes: jpeg.length, pngBytes: png.length, sourceBytes, members }
}

// Only retain the index across frame boundaries. Replay of the lens model
// is a separate operation, required before any marker review or registration.
async function inventory(path: string, digest: string) {
  const root = dirname(path)
  const plan = await readMissionFile(path, { maxBytes: 1024 * 1024, preserveBom: true })
  return inspectPlan(root, plan, digest)
}

async function inspectPlan(root: string, plan: string, digest: string) {
  const input = archiveVisitPlan(plan, digest)
  const frames = [], requests = new Set<string>(), lens = fullStillLens()
  let sourceBytes = 0, jpegBytes = 0, pngBytes = 0, uncollected = 0
  for (const frame of input) {
    const entry = await inspect(root, frame, lens)
    check(!requests.has(entry.requestId) && (!frames.length || frames[0]!.calibrationSha256 === entry.calibrationSha256))
    requests.add(entry.requestId)
    frames.push(entry)
    sourceBytes += entry.sourceBytes
    jpegBytes += entry.jpegBytes
    pngBytes += entry.pngBytes
    uncollected += entry.sourceBytes
    if (uncollected >= 16 * 1024 * 1024 || frames.length % 16 === 0) {
      collectGarbageIfAvailable()
      uncollected = 0
    }
  }
  const summary = { kind: 'imx500-visit-archive-v1', planSha256: digest, count: frames.length, sourceBytes,
    jpegBytes, pngBytes, correctionReplayed: false, registrationAllowed: false, physicalAccuracyVerified: false }
  const manifest = JSON.stringify({ ...summary, frames }) + '\n'
  const files = frames.flatMap(frame => frame.members.map(member => {
    const path = frame.directory + '/' + member.path
    return { ...member, path, source: join(root, path) }
  }))
  return { summary, manifest, plan, files, frames }
}

export async function archiveVisit(path: string, digest: string, destination: string) {
  return publishVisit(await inventory(resolve(path), digest), destination)
}

export async function archiveCheckedFrames(root: string, frames: ReturnType<typeof archiveVisitPlan>, destination: string) {
  const plan = JSON.stringify({ profile: 'imx500-visit-v1', frames }) + '\n'
  return publishVisit(await inspectPlan(root, plan, pestHash(plan)), destination)
}

async function publishVisit({ summary, manifest, plan, files }: Awaited<ReturnType<typeof inspectPlan>>, destination: string) {
  const result = await writeVisitArchive(destination, plan, manifest, files)
  return { ...summary, ...result, manifestSha256: pestHash(manifest) }
}

// Never use paths supplied by the completion manifest. Regenerate the index
// from the pinned plan and reject any missing, extra or linked member.
export async function verifiedVisitIndex(directory: string, digest: string) {
  const root = resolve(directory)
  const rootBefore = await lstat(root)
  check(!rootBefore.isSymbolicLink() && rootBefore.isDirectory())
  const saved = await readMissionFile(join(root, 'manifest.json'), { maxBytes: 2 * 1024 * 1024, preserveBom: true })
  check(pestHash(saved) === digest)
  const parsedSaved = parseJsonSafe(saved, invalidArchive)
  check(isPlainRecord(parsedSaved) && typeof parsedSaved.planSha256 === 'string')
  const { summary, manifest, files, frames } = await inventory(join(root, 'plan.json'), parsedSaved.planSha256)
  check(saved === manifest)
  const expected = new Set(['manifest.json', 'plan.json', ...files.map(f => f.path)])
  const dirs = new Set([''])
  for (const file of files) dirs.add(dirname(file.path))
  const seenDirs: Array<{ dirPath: string, dev: number, ino: number }> = []
  for (const parent of dirs) {
    const dirPath = join(root, parent)
    const dirStat = await lstat(dirPath)
    check(dirStat.isDirectory() && !dirStat.isSymbolicLink())
    seenDirs.push({ dirPath, dev: dirStat.dev, ino: dirStat.ino })
    for await (const entry of await opendir(dirPath)) {
      if (entry.isSymbolicLink()) check(false)
      const key = parent ? parent + '/' + entry.name : entry.name
      if (entry.isDirectory()) check(dirs.has(key))
      else check(entry.isFile() && expected.delete(key))
    }
  }
  check(!expected.size)
  const rootAfter = await lstat(root)
  check(!rootAfter.isSymbolicLink() && rootAfter.isDirectory() && rootAfter.dev === rootBefore.dev && rootAfter.ino === rootBefore.ino)
  for (const { dirPath, dev, ino } of seenDirs) {
    const afterStat = await lstat(dirPath)
    check(!afterStat.isSymbolicLink() && afterStat.isDirectory() && afterStat.dev === dev && afterStat.ino === ino)
  }
  return { receipt: { ...summary, manifestSha256: digest }, frames }
}

export async function verifyVisit(directory: string, digest: string) {
  return (await verifiedVisitIndex(directory, digest)).receipt
}
