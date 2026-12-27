import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Readable } from 'node:stream'
import { isDeepStrictEqual } from 'node:util'
import { parseJsonText } from '@stacksjs/router/json'
import { DownloadHTTPError, Updater } from 'tuf-js'
import { directory, imageLimit, metadataLimit, regularFile, repositoryFile, safePath, sha256, writeExclusive } from './files'
import { object, validateMetadata } from './metadata'
import { admitSignedRuntime } from './manifest'
import { finishRuntimeCandidate, runtimeCandidateOutput } from './candidate-files'
import { admitPolicy } from './policy'
import type { RuntimeFirmwarePolicy } from './policy'
export type { RuntimeFirmwarePolicy } from './policy'

export interface RuntimeFirmwareStage {
  schema: 'drone-runtime-stage-v1'
  target: string
  platform: RuntimeFirmwarePolicy['platform']
  trustedRootSha256: string
  rootVersion: number
  releaseSequence: number
  protocolVersion: 1
  sourceRevision: string
  signerDeclaredProfile: 'neutral-bench'
  length: number
  sha256: string
  physicalDeploymentAllowed: false
  trustStatePersisted: false
}

/** In-process offline fetcher for TUF verification. No loopback server or external network is used. */
async function verifyRepository(repository: string, root: Buffer, work: string, policy: RuntimeFirmwarePolicy, download?: string, referenceTime?: Date) {
  if (referenceTime !== undefined) {
    const ms = referenceTime instanceof Date ? Date.prototype.getTime.call(referenceTime) : Number.NaN
    if (!Number.isSafeInteger(ms) || ms < 1 || ms > 253402300799000) throw new RangeError('Invalid TUF reference time')
  }
  validateMetadata(root)
  const fetched = new Map<string, Buffer>()
  let requests = 0, received = 0
  const load = (url: string, limit: number): Buffer => {
    const parsed = new URL(url)
    if (parsed.origin !== 'https://offline.invalid' || parsed.search || parsed.hash) throw new Error('Unsupported offline repository URL')
    if (++requests > 64) throw new Error('Offline repository request budget exceeded')
    const path = parsed.pathname.slice(1)
    safePath(path)
    if (!path.startsWith('targets/') && !/^metadata\/[a-z0-9][a-z0-9._-]{0,179}\.json$/i.test(path)) throw new Error('Unsupported metadata path')
    let bytes = fetched.get(path)
    if (!bytes) {
      const cap = Math.min(limit, path.startsWith('metadata/') ? metadataLimit : imageLimit)
      try { bytes = repositoryFile(repository, path, cap) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new DownloadHTTPError('Offline repository file is absent', 404)
        throw error
      }
      if (path.startsWith('metadata/')) validateMetadata(bytes)
      received += bytes.length
      if (received > 32 * 1024 * 1024) throw new Error('Repository byte budget exceeded')
      fetched.set(path, bytes)
    }
    if (bytes.length > limit) throw new Error('Repository file exceeds TUF length limit')
    return Buffer.from(bytes)
  }
  const fetcher = {
    async downloadBytes(url: string, limit: number) { return load(url, limit) },
    async downloadFile<T>(url: string, limit: number, handler: (file: string) => Promise<T>): Promise<T> {
      const bytes = load(url, limit)
      const temp = join(work, '.target-download.bin')
      writeExclusive(temp, bytes)
      try { return await handler(temp) }
      finally { rmSync(temp, { force: true }) }
    },
  }
  mkdirSync(work, { mode: 0o700 })
  try {
    writeExclusive(join(work, 'root.json'), root)
    const base = 'https://offline.invalid/'
    const updater = new Updater({
      metadataDir: work,
      metadataBaseUrl: `${base}metadata/`,
      targetBaseUrl: `${base}targets/`,
      fetcher,
      ...(referenceTime ? { referenceTime } : {}),
      config: { maxRootRotations: 16, maxDelegations: 16, rootMaxLength: metadataLimit, timestampMaxLength: metadataLimit, snapshotMaxLength: metadataLimit, targetsMaxLength: metadataLimit, fetchTimeout: 5000, fetchRetry: false },
    })
    await updater.refresh()
    const info = await updater.getTargetInfo(policy.target)
    if (!info) throw new Error('Selected firmware target is absent')
    const runtime = admitSignedRuntime(info, policy)
    if (download) await updater.downloadTarget(info, download)
    const latest = object(parseJsonText(regularFile(join(work, 'root.json'), metadataLimit).toString('utf8'), { rejectDuplicateKeys: true }))
    const rootVersion = object(latest.signed).version
    if (!Number.isSafeInteger(rootVersion)) throw new Error('Invalid verified root version')
    const result: RuntimeFirmwareStage = { schema: 'drone-runtime-stage-v1', target: policy.target, platform: policy.platform, trustedRootSha256: policy.trustedRootSha256, rootVersion: rootVersion as number, ...runtime, protocolVersion: 1, signerDeclaredProfile: 'neutral-bench', length: info.length, sha256: info.hashes.sha256!, physicalDeploymentAllowed: false, trustStatePersisted: false }
    return { result, fetched, info }
  }
  finally { rmSync(work, { recursive: true, force: true }) }
}

/** Exclusive offline candidate only. This never changes installed firmware, boot slots or trust floors. */
export async function stageRuntimeFirmware(options: RuntimeFirmwarePolicy & { repository: string, trustedRoot: string, output: string, referenceTime?: Date }): Promise<RuntimeFirmwareStage> {
  const policy = admitPolicy(options)
  const repository = realpathSync(options.repository), output = runtimeCandidateOutput(options.output, [repository])
  directory(repository)
  if (existsSync(output)) throw new Error('Candidate output directory already exists')
  const root = regularFile(options.trustedRoot, metadataLimit)
  if (sha256(root) !== policy.trustedRootSha256) throw new Error('Trusted root SHA-256 does not match the independent pin')
  const work = mkdtempSync(join(tmpdir(), 'drone-update-stage-'))
  try {
    const stagedImage = join(work, 'image.bin')
    const { result, fetched, info } = await verifyRepository(repository, root, join(work, 'verification'), policy, stagedImage, options.referenceTime)
    const image = regularFile(stagedImage, imageLimit)
    mkdirSync(output, { mode: 0o700 })
    try {
      writeExclusive(join(output, 'trust-root.json'), root)
      writeExclusive(join(output, 'image.bin'), image)
      await finishRuntimeCandidate(output, info, result, fetched)
    }
    catch (error) {
      try { rmSync(output, { recursive: true, force: true }) }
      catch { /* preserve original error */ }
      throw error
    }
    return result
  }
  finally { rmSync(work, { recursive: true, force: true }) }
}

/** Re-authenticate staged metadata and image using caller-supplied trust/policy, never a self-asserted receipt. */
export async function inspectStagedRuntimeFirmware(options: RuntimeFirmwarePolicy & { directory: string, referenceTime?: Date }): Promise<RuntimeFirmwareStage> {
  const policy = admitPolicy(options), candidate = resolve(options.directory)
  directory(candidate)
  const receipt: unknown = parseJsonText(regularFile(join(candidate, 'stage.json'), 16384).toString('utf8'), { rejectDuplicateKeys: true })
  const root = regularFile(join(candidate, 'trust-root.json'), metadataLimit)
  if (sha256(root) !== policy.trustedRootSha256) throw new Error('Trusted root SHA-256 does not match the independent pin')
  const work = mkdtempSync(join(tmpdir(), 'drone-update-inspect-'))
  try {
    const targetCopy = join(work, 'archived-target.bin')
    const { result, fetched, info } = await verifyRepository(join(candidate, 'repository'), root, join(work, 'metadata'), policy, targetCopy, options.referenceTime)
    const imageBytes = regularFile(join(candidate, 'image.bin'), imageLimit)
    await info.verify(Readable.from(imageBytes))
    const archivedBytes = regularFile(targetCopy, imageLimit)
    if (!archivedBytes.equals(imageBytes)) throw new Error('Staged image does not match archived repository target')
    const expectedFiles = new Set<string>(['trust-root.json', 'image.bin', 'stage.json'])
    const expectedDirs = new Set<string>(['repository'])
    for (const rel of fetched.keys()) {
      expectedFiles.add(`repository/${rel}`)
      const parts = `repository/${rel}`.split('/')
      for (let i = 1; i < parts.length; i++) expectedDirs.add(parts.slice(0, i).join('/'))
    }
    const seenFiles = new Set<string>()
    const verifyTree = (relativeDir: string, depth: number) => {
      if (depth > 8) throw new Error('Unexpected candidate directory depth')
      const base = relativeDir ? join(candidate, relativeDir) : candidate
      const names = readdirSync(base)
      if (names.length > 64) throw new Error('Unexpected candidate entry count')
      for (const name of names) {
        const rel = relativeDir ? `${relativeDir}/${name}` : name
        const stat = lstatSync(join(candidate, rel))
        if (stat.isSymbolicLink()) throw new Error('Unexpected symlink in staged candidate')
        if (stat.isDirectory()) {
          if (!expectedDirs.has(rel)) throw new Error('Unexpected directory in staged candidate')
          verifyTree(rel, depth + 1)
        }
        else if (stat.isFile()) {
          if (!expectedFiles.has(rel)) throw new Error('Unexpected file in staged candidate')
          seenFiles.add(rel)
        }
        else throw new Error('Unexpected entry in staged candidate')
      }
    }
    verifyTree('', 0)
    if (seenFiles.size !== expectedFiles.size) throw new Error('Staged candidate is missing expected files')
    if (!isDeepStrictEqual(receipt, result)) throw new Error('Staged receipt does not match re-authenticated image metadata')
    return result
  }
  finally { rmSync(work, { recursive: true, force: true }) }
}
