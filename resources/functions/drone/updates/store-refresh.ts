import type { Database } from 'bun:sqlite'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { parseJsonText } from '@stacksjs/router/json'
import { DownloadHTTPError, Updater } from 'tuf-js'
import { finishRuntimeCandidate, runtimeCandidateOutput } from './candidate-files'
import { directory, imageLimit, metadataLimit, repositoryFile, safePath, sha256, writeExclusive } from './files'
import { admitSignedRuntime, RuntimeManifestRejected } from './manifest'
import { object, validateMetadata } from './metadata'
import type { RuntimeFirmwareStage } from './staging'
import { acquireRuntimeTime } from './time'
import type { RuntimeTimeExchange } from './time'
import {
  activeAttempts, activeMetadata, checkedMetadataBytes, checkCurrentSchema, state, summary,
  upgradeFormat, withOpenStore,
} from './store-db'
import { maximumAttempts, maximumGeneration } from './store-types'
import type {
  Binding, InputRow, MetadataRow, PreparedRuntimeFirmware, ProgressObserver, RefreshOptions,
  RuntimeTrustStoreSummary, RuntimeUpdateClock, StoreReference, VerifiedSelection,
} from './store-types'

/** A store with a time authority accepts only that. It cannot fall back to a clock the caller vouches for. */
async function openClock(clock: RuntimeUpdateClock | RuntimeTimeExchange, binding: Binding): Promise<RuntimeUpdateClock> {
  if (binding.timeAuthority) {
    if (!clock || !('exchange' in clock) || typeof clock.exchange !== 'function') throw new Error('This update store needs time signed by its pinned authority')
    return acquireRuntimeTime({ authority: binding.timeAuthority, storeId: binding.storeId, exchange: request => clock.exchange(request) })
  }
  if (!clock || !('read' in clock) || typeof clock.read !== 'function') throw new Error('An independently trusted update clock is required')
  const { source, read } = clock
  return { source, read: () => read.call(clock) }
}
export function clockReading(clock: RuntimeUpdateClock, floor: number) {
  if (!clock || typeof clock.source !== 'string' || !/^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(clock.source) || typeof clock.read !== 'function') throw new Error('An independently trusted update clock is required')
  const source = clock.source, time = clock.read()
  const milliseconds = time instanceof Date ? Date.prototype.getTime.call(time) : Number.NaN
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 1 || milliseconds > 253402300799000 || milliseconds < floor) throw new Error('Invalid or reversed update clock')
  return { source, time: new Date(milliseconds) }
}
function authorities(bytes: Uint8Array) {
  const roles = object(object(object(parseJsonText(Buffer.from(bytes).toString('utf8'), { rejectDuplicateKeys: true })).signed).roles)
  // Per TUF 5.3.10, only timestamp/snapshot authority rotations invalidate anti-rollback epoch floors.
  return JSON.stringify(['timestamp', 'snapshot'].map(name => {
    const role = object(roles[name])
    if (!Array.isArray(role.keyids) || !role.keyids.every(id => typeof id === 'string')) throw new Error('Invalid verified role authority')
    return { keyids: [...role.keyids].sort(), threshold: role.threshold }
  }))
}
function workingCache(db: Database, generation: number) {
  const path = mkdtempSync(join(tmpdir(), 'drone-update-refresh-'))
  try {
    for (const row of activeMetadata(db, generation)) {
      if (!/^[a-z0-9][a-z0-9._-]{0,179}$/i.test(row.role)) throw new Error('Unsafe protected metadata role')
      writeExclusive(join(path, `${row.role}.json`), checkedMetadataBytes(row))
    }
    return path
  }
  catch (error) { rmSync(path, { recursive: true, force: true }); throw error }
}
function invalidateActiveCache(cache: string) {
  for (const name of readdirSync(cache)) {
    if (name === 'root.json' || !name.endsWith('.json')) continue
    try { unlinkSync(join(cache, name)) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  }
}
export function reachableRoles(rows: MetadataRow[]): Set<string> {
  const byRole = new Map(rows.map(row => [row.role, row]))
  const active = new Set(['root', 'timestamp', 'snapshot', 'targets'])
  const queue = ['targets']
  while (queue.length) {
    const role = queue.shift()!
    const row = byRole.get(role)
    if (!row) continue
    const signed = object(object(parseJsonText(checkedMetadataBytes(row).toString('utf8'), { rejectDuplicateKeys: true })).signed)
    const delegations = signed.delegations ? object(signed.delegations) : null
    const roles = delegations && Array.isArray(delegations.roles) ? delegations.roles : []
    for (const item of roles) {
      const name = object(item).name
      if (typeof name === 'string' && !active.has(name)) { active.add(name); queue.push(name) }
    }
  }
  return active
}
function commitMetadata(db: Database, binding: Binding, attempt: string, ordinal: number, role: string, bytes: Buffer) {
  validateMetadata(bytes)
  if (bytes.length > metadataLimit || !/^[a-z0-9][a-z0-9._-]{0,179}$/i.test(role)) throw new Error('Invalid verified metadata observation')
  const version = object(object(parseJsonText(bytes.toString('utf8'), { rejectDuplicateKeys: true })).signed).version as number
  const current = state(db, binding), rows = activeMetadata(db, current.generation), prior = rows.find(row => row.role === role)!
  const root = rows.find(row => row.role === 'root')!
  if (current.generation >= maximumGeneration || (role === 'root' && version !== root.version + 1) || (prior && (version < prior.version || (version === prior.version && sha256(bytes) !== prior.sha256)))) throw new Error('Protected metadata floor or history limit rejected advancement')
  const changed = role === 'root' && authorities(root.bytes) !== authorities(bytes), epoch = root.epoch + (changed ? 1 : 0)
  db.transaction(() => {
    db.query('INSERT INTO metadata VALUES(?, ?, ?, ?, ?, ?, ?, ?)').run(current.generation + 1, attempt, ordinal, role, version, epoch, bytes, sha256(bytes))
    db.query('UPDATE store_state SET generation = ? WHERE id = 1').run(current.generation + 1)
  })()
  const readback = db.query<MetadataRow, [number]>('SELECT * FROM metadata WHERE generation = ?').get(current.generation + 1)
  if (!readback || readback.sha256 !== sha256(bytes) || !Buffer.from(readback.bytes).equals(bytes)) throw new Error('Verified metadata commit readback failed')
  return changed
}

export async function refreshAndComplete<T>(options: RefreshOptions, complete: (selection: VerifiedSelection) => Promise<T>, before?: (db: Database) => void, previousAttemptId?: string): Promise<{ store: Readonly<RuntimeTrustStoreSummary>, value: T }> {
  options = { ...options }
  // Run interactive time-authority exchanges outside writer.sqlite BEGIN IMMEDIATE so
  // concurrent readers/operators are not blocked for up to 10 minutes during manual signing.
  const preflight = await withOpenStore(options, (db, binding) => {
    before?.(db)
    const unresolved = activeAttempts(db)
    if (previousAttemptId) {
      if (unresolved.length !== 1 || unresolved[0]!.id !== previousAttemptId) throw new Error('Exact unresolved update attempt required for maintenance continuation')
    }
    else if (unresolved.length) throw new Error('An unresolved update attempt requires recovery')
    if (db.query<{ count: number }, []>('SELECT count(*) AS count FROM attempts').get()!.count >= maximumAttempts) throw new Error('Update attempt history limit reached. Move the store to continue')
    return { storeId: binding.storeId, timeAuthority: binding.timeAuthority }
  })
  const preacquiredClock = preflight.timeAuthority
    ? await openClock(options.clock, { storeId: preflight.storeId, timeAuthority: preflight.timeAuthority } as Binding)
    : null
  return withOpenStore(options, async (db, binding, trusted, path) => {
    before?.(db)
    const unresolved = activeAttempts(db)
    if (previousAttemptId) {
      if (unresolved.length !== 1 || unresolved[0]!.id !== previousAttemptId) throw new Error('Exact unresolved update attempt required for maintenance continuation')
    }
    else if (unresolved.length) throw new Error('An unresolved update attempt requires recovery')
    const current = state(db, binding)
    if (db.query<{ count: number }, []>('SELECT count(*) AS count FROM attempts').get()!.count >= maximumAttempts) throw new Error('Update attempt history limit reached. Move the store to continue')
    if (binding.storeId !== preflight.storeId || binding.timeAuthority !== preflight.timeAuthority) throw new Error('Update-store binding changed during time acquisition')
    const clock = preacquiredClock ?? await openClock(options.clock, binding), now = clockReading(clock, current.clock_floor_ms)
    const source = realpathSync(options.repository); directory(source)
    const cache = workingCache(db, current.generation), attempt = randomBytes(16).toString('hex')
    let requests = 0, received = 0, observations = 0
    try {
      db.transaction(() => {
        if (previousAttemptId) upgradeFormat(db, 4)
        db.query("INSERT INTO attempts VALUES(?, ?, ?, ?, 'pending', NULL)").run(attempt, current.generation, now.time.getTime(), now.source)
        db.query('UPDATE store_state SET clock_floor_ms = ? WHERE id = 1').run(now.time.getTime())
        if (previousAttemptId) db.query('INSERT INTO maintenance_handoffs VALUES(?, ?, ?)').run(previousAttemptId, attempt, current.generation)
      })()
      if (previousAttemptId) {
        checkCurrentSchema(db)
        await options.onProgress?.(Object.freeze({ phase: 'maintenance-handoff-committed', ordinal: 0 }))
      }
      const fetcher = {
        async downloadBytes(url: string, limit: number) {
          const address = new URL(url), relPath = address.pathname.slice('/metadata/'.length)
          if (address.origin !== 'https://offline.invalid' || !address.pathname.startsWith('/metadata/') || address.search || address.hash || !/^(?:[0-9]+\.)?[a-z0-9][a-z0-9._-]{0,179}\.json$/i.test(relPath) || requests >= 64) throw new Error('Unsupported or excessive metadata request')
          safePath(relPath)
          let bytes: Buffer | null = null
          try { bytes = repositoryFile(source, `metadata/${relPath}`, Math.min(limit, metadataLimit)); validateMetadata(bytes) }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
          received += bytes?.length ?? 0
          if (received > 32 * 1024 * 1024) throw new Error('Metadata input budget exceeded')
          const index = requests++
          db.transaction(() => db.query('INSERT INTO inputs VALUES(?, ?, ?, ?, ?, ?)').run(attempt, index, relPath, bytes ? 200 : 404, bytes, bytes ? sha256(bytes) : null))()
          const saved = db.query<InputRow, [string, number]>('SELECT * FROM inputs WHERE attempt_id = ? AND ordinal = ?').get(attempt, index)
          if (!saved || saved.path !== relPath || saved.status !== (bytes ? 200 : 404) || (bytes ? !saved.bytes || !Buffer.from(saved.bytes).equals(bytes) || saved.sha256 !== sha256(bytes) : saved.bytes !== null || saved.sha256 !== null)) throw new Error('Metadata input commit readback failed')
          try { await options.onProgress?.(Object.freeze({ phase: 'input-committed', ordinal: index })) }
          catch (cause) { throw new Error('Update input progress observer rejected', { cause }) }
          if (!bytes) throw new DownloadHTTPError('Offline metadata is absent', 404)
          return Buffer.from(bytes)
        },
        async downloadFile(): Promise<never> { throw new Error('Metadata refresh never downloads an image') },
      }
      const updater = new Updater({ metadataDir: cache, metadataBaseUrl: 'https://offline.invalid/metadata/', fetcher, referenceTime: now.time, config: { maxRootRotations: 16, maxDelegations: 16, rootMaxLength: metadataLimit, timestampMaxLength: metadataLimit, snapshotMaxLength: metadataLimit, targetsMaxLength: metadataLimit }, async onVerifiedMetadata(role, bytes) {
        const index = observations++
        if (commitMetadata(db, binding, attempt, index, role, bytes)) invalidateActiveCache(cache)
        await options.onProgress?.(Object.freeze({ phase: 'metadata-committed', ordinal: index }))
      } })
      await updater.refresh()
      const info = await updater.getTargetInfo(trusted.policy.target)
      if (!info) throw new Error('Selected runtime target is absent')
      const runtime = admitSignedRuntime(info, { ...trusted.policy, minimumReleaseSequence: state(db, binding).release_floor })
      db.transaction(() => {
        db.query('UPDATE store_state SET release_floor = max(release_floor, ?) WHERE id = 1').run(runtime.releaseSequence)
        db.query('UPDATE attempts SET accepted_release = ? WHERE id = ?').run(runtime.releaseSequence, attempt)
      })()
      const value = await complete({ clock, db, binding, trusted, source, info, runtime, attempt, path })
      db.query("UPDATE attempts SET phase = 'verified' WHERE id = ?").run(attempt)
      return { store: summary(db, binding, options.storeSha256), value }
    }
    catch (error) {
      try { db.query("UPDATE attempts SET phase = 'maintenance' WHERE id = ?").run(attempt) }
      catch (persistence) { throw new AggregateError([error, persistence], 'Update failed and maintenance state could not be recorded') }
      throw error
    }
    finally { rmSync(cache, { recursive: true, force: true }) }
  })
}

/** Verify bounded offline metadata and retain its accepted prefix. This never downloads an image. */
export async function refreshRuntimeTrustStore(options: RefreshOptions): Promise<Readonly<RuntimeTrustStoreSummary>> {
  return (await refreshAndComplete(options, async () => undefined)).store
}

/** Explicitly retain an unresolved attempt and require a fresh fully verified successor. No trust/floor reset. */
export async function continueRuntimeTrustMaintenance(options: RefreshOptions & { previousAttemptId: string, acknowledgeUnresolvedInputs: true }): Promise<Readonly<RuntimeTrustStoreSummary>> {
  options = { ...options }
  if (options.acknowledgeUnresolvedInputs !== true || typeof options.previousAttemptId !== 'string' || !/^[a-f0-9]{32}$/.test(options.previousAttemptId)) throw new Error('Explicit acknowledgement and exact unresolved attempt identity required')
  return (await refreshAndComplete(options, async () => undefined, undefined, options.previousAttemptId)).store
}

export function candidateDescription({ db, binding, trusted, info, runtime }: VerifiedSelection): RuntimeFirmwareStage {
  const root = activeMetadata(db, state(db, binding).generation).find(row => row.role === 'root')!
  return { schema: 'drone-runtime-stage-v1', target: trusted.policy.target, platform: trusted.policy.platform, trustedRootSha256: root.sha256, rootVersion: root.version, ...runtime, protocolVersion: 1, signerDeclaredProfile: 'neutral-bench', length: info.length, sha256: info.hashes.sha256!, trustStatePersisted: false, physicalDeploymentAllowed: false }
}

export async function writePreparedCandidate(selection: VerifiedSelection, output: string, onProgress?: ProgressObserver) {
  const { db, binding, source, info } = selection
  const rows = activeMetadata(db, state(db, binding).generation), root = rows.find(row => row.role === 'root')!
  const rootBytes = checkedMetadataBytes(root), consistent = object(object(parseJsonText(rootBytes.toString('utf8'), { rejectDuplicateKeys: true })).signed).consistent_snapshot === true
  const path = consistent ? info.path.replace(/([^/]+)$/, `${info.hashes.sha256}.$1`) : info.path
  const image = repositoryFile(source, `targets/${path}`, imageLimit)
  await info.verify(Readable.from(image))
  const files = new Map<string, Buffer>()
  for (const row of rows) {
    if (row.role === 'root') continue
    files.set(`metadata/${row.role === 'timestamp' || !consistent ? '' : `${row.version}.`}${row.role}.json`, checkedMetadataBytes(row))
  }
  files.set(`targets/${path}`, image)
  const candidate = candidateDescription(selection)
  mkdirSync(output, { mode: 0o700 })
  try {
    writeExclusive(join(output, 'trust-root.json'), rootBytes)
    writeExclusive(join(output, 'image.bin'), image)
    await onProgress?.(Object.freeze({ phase: 'image-written', ordinal: 0 }))
    await finishRuntimeCandidate(output, info, candidate, files)
    await onProgress?.(Object.freeze({ phase: 'candidate-completed', ordinal: 0 }))
    return Object.freeze(candidate)
  }
  catch (error) {
    try { rmSync(output, { recursive: true, force: true }) } catch {}
    throw error
  }
}

/** Authenticate an image under current protected metadata. Never installs, selects or confirms firmware. */
export async function prepareRuntimeFirmwareUpdate(options: RefreshOptions & { output: string }): Promise<Readonly<PreparedRuntimeFirmware>> {
  options = { ...options }
  const output = runtimeCandidateOutput(options.output, [options.repository, options.directory, options.enrollmentDirectory])
  const result = await refreshAndComplete(options, selection => writePreparedCandidate(selection, output, options.onProgress))
  return Object.freeze({ schema: 'drone-runtime-prepared-image-v1', store: result.store, candidate: result.value, trustStatePersisted: true, physicalDeploymentAllowed: false })
}

function causedBy(error: unknown, marker: Error) {
  const seen = new Set<unknown>()
  for (let value = error; value instanceof Error && !seen.has(value) && seen.size < 8; value = Object.getOwnPropertyDescriptor(value, 'cause')?.value) {
    if (value === marker) return true
    seen.add(value)
  }
  return false
}

/** Replay an interrupted attempt from its exact base and durable inputs. This only retains floors, never authorizes image use. */
export async function recoverRuntimeTrustStore(options: StoreReference): Promise<Readonly<RuntimeTrustStoreSummary>> {
  options = { ...options }
  return withOpenStore(options, async (db, binding, trusted) => {
    const pending = activeAttempts(db)
    if (pending.length !== 1) throw new Error('Exactly one unresolved attempt is required for recovery')
    const attempt = pending[0]!, current = state(db, binding)
    const inputs = db.query<InputRow, [string]>('SELECT * FROM inputs WHERE attempt_id = ? ORDER BY ordinal').all(attempt.id)
    const committed = db.query<MetadataRow, [number]>('SELECT * FROM metadata WHERE generation > ? ORDER BY generation').all(attempt.base_generation)
    if (inputs.length > 64 || inputs.some((row, index) => row.ordinal !== index) || committed.some((row, index) => row.attempt_id !== attempt.id || row.ordinal !== index || row.generation !== attempt.base_generation + index + 1) || current.generation !== attempt.base_generation + committed.length) throw new Error('Interrupted attempt history is inconsistent')
    const cache = workingCache(db, attempt.base_generation), end = new Error('Recorded metadata input boundary reached')
    let replayRoot = activeMetadata(db, attempt.base_generation).find(row => row.role === 'root')!
    let delivered = 0, observed = 0, received = 0, release: number | null = null
    try {
      const fetcher = {
        async downloadBytes(url: string, limit: number) {
          const address = new URL(url), path = address.pathname.slice('/metadata/'.length)
          if (address.origin !== 'https://offline.invalid' || !address.pathname.startsWith('/metadata/') || address.search || address.hash) throw new Error('Unexpected recovery request')
          const item = inputs[delivered]
          if (!item) throw end
          if (item.path !== path) throw new Error('Recovery request differs from recorded input')
          delivered++
          if (item.status === 404) {
            if (item.bytes !== null || item.sha256 !== null) throw new Error('Invalid recorded missing response')
            throw new DownloadHTTPError('Recorded offline metadata is absent', 404)
          }
          if (!item.bytes) throw new Error('Missing recorded metadata bytes')
          const bytes = Buffer.from(item.bytes)
          received += bytes.length
          if (bytes.length < 1 || bytes.length > Math.min(limit, metadataLimit) || received > 32 * 1024 * 1024 || sha256(bytes) !== item.sha256) throw new Error('Recorded metadata input integrity or budget failure')
          validateMetadata(bytes)
          return bytes
        },
        async downloadFile(): Promise<never> { throw new Error('Recovery never downloads an image') },
      }
      const updater = new Updater({ metadataDir: cache, metadataBaseUrl: 'https://offline.invalid/metadata/', fetcher, referenceTime: new Date(attempt.started_ms), config: { maxRootRotations: 16, maxDelegations: 16, rootMaxLength: metadataLimit, timestampMaxLength: metadataLimit, snapshotMaxLength: metadataLimit, targetsMaxLength: metadataLimit }, onVerifiedMetadata(role, bytes) {
        const old = committed[observed], changed = role === 'root' && authorities(replayRoot.bytes) !== authorities(bytes)
        const epoch = replayRoot.epoch + (changed ? 1 : 0)
        if (old) {
          if (old.role !== role || old.sha256 !== sha256(bytes) || old.epoch !== epoch || !Buffer.from(old.bytes).equals(bytes)) throw new Error('Recovered metadata differs from committed prefix')
        }
        else commitMetadata(db, binding, attempt.id, observed, role, bytes)
        if (role === 'root') replayRoot = { ...replayRoot, bytes, epoch }
        if (changed) invalidateActiveCache(cache)
        observed++
      } })
      try {
        await updater.refresh()
        const info = await updater.getTargetInfo(trusted.policy.target)
        if (!info) throw new Error('Selected runtime target is absent during recovery')
        release = admitSignedRuntime(info, { ...trusted.policy, minimumReleaseSequence: state(db, binding).release_floor }).releaseSequence
      }
      catch (error) {
        if (!causedBy(error, end) && !(error instanceof RuntimeManifestRejected)) throw error
      }
      if (delivered !== inputs.length || observed < committed.length) throw new Error('Recovery did not reproduce the full recorded prefix')
      db.transaction(() => {
        if (release !== null) db.query('UPDATE store_state SET release_floor = max(release_floor, ?) WHERE id = 1').run(release)
        db.query("UPDATE attempts SET phase = 'recovered', accepted_release = ? WHERE id = ?").run(release, attempt.id)
      })()
      return summary(db, binding, options.storeSha256)
    }
    catch (error) {
      try { db.query("UPDATE attempts SET phase = 'maintenance' WHERE id = ?").run(attempt.id) }
      catch (persistence) { throw new AggregateError([error, persistence], 'Recovery failed and maintenance state could not be recorded') }
      throw error
    }
    finally { rmSync(cache, { recursive: true, force: true }) }
  })
}
