import { visitArchiveLimits } from './visit-limits'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, realpath, statfs, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { Buffer } from 'node:buffer'
import { parseJsonText } from '@stacksjs/router/json'
import { expectPlainRecord, isPlainRecord } from '../drone/shared/plain-data'

export async function writeSynced(path: string, data: Uint8Array | string) {
  const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600)
  try { await file.writeFile(data); await file.sync() }
  finally { await file.close() }
}

/** Raised before anything is created, so the destination is still free to use. */
export class ArtifactSpaceError extends RangeError {
  constructor() { super('Insufficient space for this artifact'); this.name = 'ArtifactSpaceError' }
}

export interface CompletedArtifactEntry { path: string, contents: string | Uint8Array }
export const completedArtifactLimits = Object.freeze({ files: 1024, bytes: 128 * 1024 * 1024, manifestBytes: 16 * 1024 * 1024, depth: 4 })
/**
 * Publish a new private local artifact after syncing its files and directory entries.
 * Parents must be operator controlled. Requires hard links and directory fsync;
 * this protocol is not a tested storage hardware power-loss guarantee.
 */
export async function writeCompletedArtifact(directory: string, entries: readonly CompletedArtifactEntry[], manifestJson: string, options: { directories?: readonly string[], owned?: boolean } = {}): Promise<{ directory: string, manifest: string }> {
  return publishDirectory(directory, entries, manifestJson, options, completedArtifactLimits.files)
}

// Photos are separate from the in-memory snapshot. Their byte count and
// digest are fixed during registration and checked again during publication.
export interface ArchivePhoto { path: string, source: string, bytes: number, sha256: string }
export const photoArchiveLimits = Object.freeze({ photos: 1920, bytes: 2 ** 31, single: 32 * 1024 * 1024 })

export async function writePhotoArchive(directory: string, entries: readonly CompletedArtifactEntry[], manifestJson: string,
  photos: readonly ArchivePhoto[] = [], options: { directories?: readonly string[], owned?: boolean } = {}) {
  return publishDirectory(directory, entries, manifestJson, options, 2304, photos)
}

// A private source backup has five fixed members per camera request.
// These files are streamed. The map and in-memory artifact limits remain
// independent of the storage capacity of a camera visit.
export { visitArchiveLimits }
function snapshotArchivePhoto(raw: unknown): ArchivePhoto {
  const captured = expectPlainRecord(raw, ['path', 'source', 'bytes', 'sha256'], () => { throw new TypeError('Invalid archive photo') })
  return {
    path: captured.path as string,
    source: captured.source as string,
    bytes: captured.bytes as number,
    sha256: captured.sha256 as string,
  }
}

export async function writeVisitArchive(directory: string, plan: string, manifest: string, files: readonly ArchivePhoto[]) {
  if (!Array.isArray(files) || !files.length || files.length % 5 || files.length > visitArchiveLimits.frames * 5)
    throw new RangeError('Incomplete visit archive')
  const captured = files.map(snapshotArchivePhoto)
  const limits = new Map([['capture.jpg', 8 * 2 ** 20], ['capture.json', 65536], ['corrected/image.png', photoArchiveLimits.single],
    ['corrected/calibration.json', 512 * 1024], ['corrected/manifest.json', 65536]])
  const frames = new Set<string>()
  for (const file of captured) {
    if (typeof file.path !== 'string' || typeof file.bytes !== 'number') throw new TypeError('Invalid archive photo')
    const slash = file.path.indexOf('/')
    const maximum = limits.get(file.path.slice(slash + 1))
    if (!maximum || file.bytes > maximum) throw new RangeError('Invalid visit member')
    frames.add(file.path.slice(0, slash))
  }
  // The shared publisher also rejects duplicates and invalid frame IDs.
  if (frames.size * 5 !== captured.length) throw new RangeError('Incomplete visit archive')
  return publishDirectory(directory, [{ path: 'plan.json', contents: plan }], manifest, {},
    1 + visitArchiveLimits.frames * 5, captured, true)
}

// Independent marker review only exposes numbered corrected image pairs.
export async function writeMarkerReview(directory: string, html: string, manifest: string, files: readonly ArchivePhoto[]) {
  if (!Array.isArray(files) || !files.length || files.length % 2 || files.length > visitArchiveLimits.frames * 2)
    throw new RangeError('Incomplete review')
  const captured = files.map(snapshotArchivePhoto)
  for (const [i, file] of captured.entries()) {
    if (typeof file.path !== 'string' || typeof file.bytes !== 'number') throw new TypeError('Invalid archive photo')
    const name = 'photos/field-' + String(1 + Math.floor(i / 2)).padStart(3, '0')
    if (file.path !== name + (i % 2 ? '/manifest.json' : '/image.png') || (i % 2 && file.bytes > 65536))
      throw new RangeError('Invalid review member')
  }
  return publishDirectory(directory, [{ path: 'Review.html', contents: html }], manifest, {},
    1 + visitArchiveLimits.frames * 2, captured, 'review')
}

async function publishDirectory(directory: string, entries: readonly CompletedArtifactEntry[], manifestJson: string,
  options: { directories?: readonly string[], owned?: boolean }, maxFiles: number, photos: readonly ArchivePhoto[] = [], visit: boolean | 'review' = false) {
  if (typeof directory !== 'string' || directory.length < 1 || directory.length > 4096 || directory.includes('\0')) throw new TypeError('Invalid artifact directory')
  if (!Array.isArray(entries) || !Array.isArray(photos) || photos.length > (visit ? visitArchiveLimits.frames * 5 : photoArchiveLimits.photos) || entries.length + photos.length > maxFiles || typeof manifestJson !== 'string' || manifestJson.length > completedArtifactLimits.manifestBytes) throw new RangeError('Artifact resource limit')
  const manifestSize = Buffer.byteLength(manifestJson, 'utf8')
  if (manifestSize > completedArtifactLimits.manifestBytes) throw new RangeError('Completion manifest byte limit')
  let manifest: unknown
  try { manifest = parseJsonText(manifestJson, { rejectDuplicateKeys: true }) }
  catch { throw new TypeError('Invalid completion manifest JSON') }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new TypeError('Completion manifest must be a JSON object')
  let total = manifestSize
  const paths = new Set(['manifest.json', 'manifest.pending.json'])
  function validatePath(path: unknown): asserts path is string {
    if (typeof path !== 'string' || path.length > 240 || !/^[a-z0-9._/-]+$/i.test(path)) throw new TypeError('Invalid artifact entry path')
    const parts = path.split('/')
    if (parts.length > completedArtifactLimits.depth || parts.some(part => !part || part === '.' || part === '..' || part.length > 128)) throw new TypeError('Unsafe artifact entry path')
  }
  const files = entries.map(rawEntry => {
    const entry = expectPlainRecord(rawEntry, ['path', 'contents'], () => { throw new TypeError('Invalid artifact entry') })
    const path = entry.path
    const contents = entry.contents
    validatePath(path)
    const key = path.toLowerCase()
    if (paths.has(key)) throw new TypeError('Duplicate or reserved artifact path')
    paths.add(key)
    let size: number
    if (typeof contents === 'string') {
      size = Buffer.byteLength(contents, 'utf8')
    }
    else if (contents instanceof Uint8Array && !(typeof SharedArrayBuffer !== 'undefined' && contents.buffer instanceof SharedArrayBuffer)) size = contents.length
    else throw new TypeError('Artifact contents must be text or unshared bytes')
    total += size
    if (total > completedArtifactLimits.bytes) throw new RangeError('Artifact byte limit')
    return { path, contents }
  })
  let photoBytes = 0
  const allowed = visit === 'review'
    ? /^photos\/field-[0-9]{3}\/(image\.png|manifest\.json)$/
    : visit
      ? /^[a-z][a-z0-9-]{0,63}\/(capture\.(jpg|json)|corrected\/(image\.png|calibration\.json|manifest\.json))$/
      : /^images\/[a-z][a-z0-9-]{0,63}\.png$/
  const originals = photos.map(rawPhoto => {
    const { path, source, bytes, sha256 } = snapshotArchivePhoto(rawPhoto)
    validatePath(path)
    if (!allowed.test(path) || paths.has(path)
      || typeof source !== 'string' || !source || source.includes('\0')
      || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > photoArchiveLimits.single
      || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) throw new TypeError('Invalid archive photo')
    paths.add(path)
    photoBytes += bytes
    if (photoBytes > (visit ? visitArchiveLimits.bytes : photoArchiveLimits.bytes)) throw new RangeError('Photo archive byte limit')
    return { path, source: resolve(source), bytes, sha256 }
  })
  if (!isPlainRecord(options)) throw new TypeError('Invalid artifact directory options')
  const optionKeys = Reflect.ownKeys(options)
  if (optionKeys.some(key => key !== 'directories' && key !== 'owned')) throw new TypeError('Invalid artifact directory options')
  const optionDescriptors = Object.getOwnPropertyDescriptors(options)
  let optionDirectories: readonly string[] | undefined
  let optionOwned = false
  if ('directories' in optionDescriptors) {
    const desc = optionDescriptors.directories
    if (!desc?.enumerable || !Object.hasOwn(desc, 'value')) throw new TypeError('Invalid artifact directory options')
    if (desc.value !== undefined) {
      if (!Array.isArray(desc.value) || desc.value.length > completedArtifactLimits.files) throw new TypeError('Invalid artifact directory options')
      optionDirectories = [...desc.value]
    }
  }
  if ('owned' in optionDescriptors) {
    const desc = optionDescriptors.owned
    if (!desc?.enumerable || !Object.hasOwn(desc, 'value')) throw new TypeError('Invalid artifact directory options')
    if (desc.value !== undefined) {
      if (typeof desc.value !== 'boolean') throw new TypeError('Invalid artifact directory options')
      optionOwned = desc.value
    }
  }
  const directorySpellings = new Map<string, string>()
  function registerDirectories(path: string, includeLeaf: boolean) {
    const parts = path.split('/')
    for (let depth = 1; depth <= parts.length - (includeLeaf ? 0 : 1); depth++) {
      const parent = parts.slice(0, depth).join('/')
      const key = parent.toLowerCase()
      if (paths.has(key)) throw new TypeError('Artifact directory and file collision')
      const spelling = directorySpellings.get(key)
      if (spelling !== undefined && spelling !== parent) throw new TypeError('Artifact directory case alias collision')
      directorySpellings.set(key, parent)
    }
  }
  for (const path of optionDirectories ?? []) {
    validatePath(path)
    registerDirectories(path, true)
  }
  for (const file of files) registerDirectories(file.path, false)
  for (const photo of originals) registerDirectories(photo.path, false)
  // Validation and size accounting precede all cloning and filesystem mutation.
  const manifestBytes = new TextEncoder().encode(manifestJson)
  const snapshot = files.map(file => ({ path: file.path, bytes: typeof file.contents === 'string' ? new TextEncoder().encode(file.contents) : optionOwned ? file.contents : new Uint8Array(file.contents) }))
  const target = resolve(directory)
  const directories = [...directorySpellings.values()]
  // The archive's own directories were just created here, so none of them may be a link. Its parent may be.
  async function syncDirectory(path: string, links: 'refuse' | 'follow' = 'refuse') {
    const folder = await open(path, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (links === 'refuse' ? constants.O_NOFOLLOW : 0))
    try { await folder.sync() }
    finally { await folder.close() }
  }
  // Each file can waste part of a block, and the manifest exists twice for a moment.
  // Visit copies are large and run on the flight computer, so they also keep a reserve.
  const fs = await statfs(dirname(target))
  const blockSize = fs.frsize || fs.bsize
  const available = fs.bavail * blockSize
  const needed = total + manifestSize + photoBytes + (visit ? visitArchiveLimits.reserve : 0) + blockSize * (directories.length + files.length + originals.length + 3)
  if (!Number.isFinite(available) || available < needed) throw new ArtifactSpaceError()
  // A failure after this point leaves the directory behind without its manifest. That marks it as
  // unusable and keeps it for diagnosis, so nothing the caller named is ever deleted.
  await mkdir(target, { mode: 0o700 })
  for (const path of [...directories].sort((a, b) => a.split('/').length - b.split('/').length)) await mkdir(join(target, path), { mode: 0o700 })
  for (const file of snapshot) await writeSynced(join(target, file.path), file.bytes)
  async function assertNoAncestorSymlinks(dirPath: string) {
    const allowedSystemLinks = process.platform === 'darwin' ? new Set(['/var', '/tmp', '/etc']) : new Set<string>()
    let cur = dirPath
    for (let depth = 0; depth < 128; depth++) {
      const parent = dirname(cur)
      if (parent === cur) break
      if (!allowedSystemLinks.has(cur)) {
        const st = await lstat(cur)
        if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('Archive photo parent traversed a symbolic link')
      }
      cur = parent
    }
  }
  if (originals.length) {
    const chunk = Buffer.alloc(128 * 1024)
    for (const photo of originals) {
      const parentDir = dirname(photo.source)
      await assertNoAncestorSymlinks(parentDir)
      const parentStat = await lstat(parentDir)
      if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) throw new Error('Archive photo parent must be a directory')
      const canonicalParent = await realpath(parentDir)
      const canonicalParentStat = await lstat(canonicalParent)
      if (!canonicalParentStat.isDirectory() || canonicalParentStat.isSymbolicLink() || canonicalParentStat.dev !== parentStat.dev || canonicalParentStat.ino !== parentStat.ino)
        throw new Error('Archive photo parent traversed a symbolic link')
      const expectedSource = join(canonicalParent, basename(photo.source))
      const input = await open(expectedSource, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const stat = await input.stat()
        const linkStat = await lstat(expectedSource)
        if (!stat.isFile() || stat.size !== photo.bytes || !linkStat.isFile() || linkStat.isSymbolicLink() || stat.dev !== linkStat.dev || stat.ino !== linkStat.ino)
          throw new Error('Archive photo size or identity changed')
        const afterParentStat = await lstat(parentDir)
        if (!afterParentStat.isDirectory() || afterParentStat.isSymbolicLink() || afterParentStat.dev !== parentStat.dev || afterParentStat.ino !== parentStat.ino)
          throw new Error('Archive photo parent changed')
        const output = await open(join(target, photo.path), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600)
        try {
          const hash = createHash('sha256')
          let remaining = photo.bytes
          while (remaining > 0) {
            const { bytesRead } = await input.read(chunk, 0, Math.min(chunk.length, remaining), null)
            if (!bytesRead) throw new Error('Incomplete archive photo')
            const part = chunk.subarray(0, bytesRead)
            hash.update(part)
            for (let offset = 0; offset < part.length;) {
              const { bytesWritten } = await output.write(part, offset, part.length - offset)
              if (bytesWritten <= 0) throw new Error('Short archive photo write')
              offset += bytesWritten
            }
            remaining -= bytesRead
          }
          if ((await input.read(chunk, 0, 1, null)).bytesRead || hash.digest('hex') !== photo.sha256)
            throw new Error('Archive photo changed')
          await output.sync()
        }
        finally { await output.close() }
      }
      finally { await input.close() }
    }
  }
  for (const path of [...directories].sort((a, b) => b.split('/').length - a.split('/').length)) await syncDirectory(join(target, path))
  await syncDirectory(target)
  await syncDirectory(dirname(target), 'follow')
  const pending = join(target, 'manifest.pending.json'), completed = join(target, 'manifest.json')
  let pendingCreated = false
  try {
    const fh = await open(pending, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600)
    pendingCreated = true
    try { await fh.writeFile(manifestBytes); await fh.sync() }
    finally { await fh.close() }
    await link(pending, completed)
    await syncDirectory(target)
    await unlink(pending)
    pendingCreated = false
    await syncDirectory(target)
  }
  finally {
    if (pendingCreated) await unlink(pending).catch(() => {})
  }
  return { directory: target, manifest: completed }
}
