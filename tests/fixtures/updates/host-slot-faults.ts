import { mock } from 'bun:test'
import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import * as filesystem from 'node:fs'
import { cp, mkdir } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { createHostSourceProject } from './host-project'
import { repository, target } from './repository'
import { storageErrorCodes } from './storage-errors'

/**
 * Fails each store write of a real host trial in turn, from the selected slot to the verified attempt.
 * Runs as its own process, because the replaced `node:fs` and database methods would reach other tests.
 * The errors are injected before (or, for `lost`, just after) a real operation. `host-write-limit.ts`
 * covers a real short write and `database-faults.ts` a database that really cannot grow.
 */
type Kind = 'mkdir' | 'write' | 'sync' | 'statement' | 'commit'
/** `once` fails one operation, `lost` commits and then loses the reply, `persistent` also fails every later write. */
type Mode = 'once' | 'lost' | 'persistent'
interface Operation { kind: Kind, name: string }
const real = { ...filesystem }
let store = '', recording = false, operations: Operation[] = []
let armed: { at: number, mode: Mode, code: string } | null = null
const opened = new Map<number, string>()

function failure() { return Object.assign(new Error(`${armed!.code}: injected storage failure`), { code: armed!.code }) }
/** Counts one store write. True when this one must fail. Every call is recorded, so a clean run lists all of them. */
function due(kind: Kind, name: string) {
  if (!recording) return false
  operations.push({ kind, name })
  const index = operations.length - 1
  return armed !== null && armed.mode !== 'lost' && (index === armed.at || armed.mode === 'persistent' && index > armed.at)
}
const inside = (path: unknown): path is string => typeof path === 'string' && path.startsWith(`${store}${sep}`)

const replaced = {
  ...real,
  openSync(...args: Parameters<typeof real.openSync>) {
    const fd = real.openSync(...args)
    if (inside(args[0]) || String(args[0]) === store) opened.set(fd, String(args[0]))
    return fd
  },
  closeSync(fd: number) { opened.delete(fd); real.closeSync(fd) },
  mkdirSync(...args: Parameters<typeof real.mkdirSync>) {
    if (inside(args[0]) && due('mkdir', 'directory')) throw failure()
    return real.mkdirSync(...args)
  },
  writeSync(fd: number, bytes: Uint8Array, offset: number, length: number) {
    if (opened.has(fd) && due('write', 'image')) {
      real.writeSync(fd, bytes, offset, Math.floor(length / 2))
      throw failure()
    }
    return real.writeSync(fd, bytes, offset, length)
  },
  fsyncSync(fd: number) {
    if (opened.has(fd) && due('sync', 'file or directory')) throw failure()
    real.fsyncSync(fd)
  },
}
mock.module('node:fs', () => ({ ...replaced, default: replaced }))

const query = Database.prototype.query, transaction = Database.prototype.transaction, wrapped = new WeakSet<object>()
Database.prototype.query = function (this: Database, sql: string) {
  const statement = query.call(this, sql)
  if (/^(?:INSERT|UPDATE|DELETE)/.test(sql) && !wrapped.has(statement)) {
    wrapped.add(statement)
    const run = statement.run
    statement.run = function (...values: Parameters<typeof run>) {
      // The slot reservation is the first write that belongs to the trial itself.
      if (store && !recording && sql.startsWith('INSERT INTO host_slots')) recording = true
      if (due('statement', sql)) throw failure()
      return run.apply(statement, values)
    }
  }
  return statement
} as typeof query
Database.prototype.transaction = function (this: Database, body: (...values: unknown[]) => unknown) {
  let index = -1
  const execute = transaction.call(this, (...values: unknown[]) => {
    const value = body(...values)
    // Failing here leaves SQLite to roll the whole transaction back, as a failed commit does.
    if (due('commit', 'transaction')) throw failure()
    index = recording ? operations.length - 1 : -1
    return value
  })
  return (...values: unknown[]) => {
    const value = execute(...values)
    if (armed?.mode === 'lost' && index === armed.at) throw failure()
    return value
  }
} as typeof transaction

const { buildRuntime } = await import('../../../resources/functions/drone/runtime/build')
const { enrollRuntimeTrust } = await import('../../../resources/functions/drone/updates/enrollment')
const { abandonRuntimeFirmwareTrial, createRuntimeTrustStore, inspectRuntimeFirmwareSlots, recoverRuntimeTrustStore, reserveRuntimeFirmwareCandidate, rollbackRuntimeFirmwareSlot, trialRuntimeFirmwareCandidate } = await import('../../../resources/functions/drone/updates/store')

const clock = { source: 'independent-host-fault-clock', read: () => new Date('2030-01-01T00:00:00Z') }

/** `single` covers one failed or unanswered write at a time, `persistent` storage that stays broken. Each half is one bounded run. */
export async function qualifyHostSlotFaults(directory: string, half: 'single' | 'persistent') {
  await mkdir(directory, { mode: 0o700 })
  const { project, sourceRevision } = await createHostSourceProject(directory)
  const image = new Uint8Array(await Bun.file((await buildRuntime({ project })).artifact).arrayBuffer())
  const source = join(directory, 'repository'), signed = await repository(source, { image, custom: { platform: 'host-neutral-bench-v1', sourceRevision } }), enrollmentDirectory = join(directory, 'enrollment')
  const { enrollmentSha256 } = enrollRuntimeTrust({ target, platform: 'host-neutral-bench-v1', trustedRootSha256: signed.rootSha256, minimumReleaseSequence: 7, trustedRoot: signed.rootPath, output: enrollmentDirectory })
  const template = join(directory, 'template'), { storeSha256 } = await createRuntimeTrustStore({ enrollmentDirectory, enrollmentSha256, output: template })
  const prepared = { enrollmentDirectory, enrollmentSha256, directory: template, storeSha256 }
  const first = await reserveRuntimeFirmwareCandidate({ ...prepared, repository: source, clock })
  const good = (await trialRuntimeFirmwareCandidate({ ...prepared, repository: source, clock, project, candidateId: first.candidate!.id })).knownGood!
  await signed.publish({ image, version: 2, custom: { releaseSequence: 9 } })
  const candidateId = (await reserveRuntimeFirmwareCandidate({ ...prepared, repository: source, clock })).candidate!.id

  async function attempt(name: string, fault: typeof armed) {
    const root = join(directory, name); await cp(template, root, { recursive: true })
    const reference = { ...prepared, directory: root }
    store = root; recording = false; operations = []; armed = fault
    const outcome = await trialRuntimeFirmwareCandidate({ ...reference, repository: source, clock, project, candidateId }).then(value => ({ value, error: null }), (error: unknown) => ({ value: null, error }))
    const recorded = operations
    store = ''; recording = false; armed = null; opened.clear()
    return { reference, outcome, recorded }
  }

  const clean = await attempt('clean', null)
  assert.equal(clean.outcome.value?.knownGood?.description.releaseSequence, 9)
  const transcript = clean.recorded.flatMap((item, at) => item.name.startsWith('INSERT INTO host_inputs') ? [at] : [])
  assert.equal(transcript.length, 214)
  // One runtime message is stored like any other, so the first, a middle and the last one stand for all 214.
  const sampled = new Set([transcript[0], transcript[107], transcript[213]])
  const states: Record<string, number> = {}, covered = new Set<string>()
  let refused = 0
  for (const [at, operation] of clean.recorded.entries()) {
    if (transcript.includes(at) && !sampled.has(at)) continue
    const modes: Mode[] = half === 'persistent' ? ['persistent'] : operation.kind === 'commit' ? ['once', 'lost'] : ['once']
    for (const mode of modes) {
      const database = operation.kind === 'statement' || operation.kind === 'commit'
      const code = database ? at % 2 ? 'SQLITE_IOERR' : 'SQLITE_FULL' : at % 2 ? 'EIO' : 'ENOSPC'
      const label = `${at} ${operation.kind} ${operation.name} ${mode}`, run = await attempt(`fault-${at}-${mode}`, { at, mode, code })
      assert.ok(run.outcome.error, `${label} must be reported`)
      assert.ok(storageErrorCodes(run.outcome.error).includes(code), `${label} must keep its cause`)
      const after = await inspectRuntimeFirmwareSlots(run.reference), trial = after.trial!.id === good.id ? null : after.trial!
      // Only a committed confirmation may move the known-good role, and it always carries its health evidence.
      const confirmed = trial?.phase === 'confirmed'
      assert.equal(after.knownGood!.id, confirmed ? trial.id : good.id, label)
      assert.equal(trial === null || trial.phase === 'confirmed' === (trial.health !== null), true, label)
      if (confirmed) assert.equal(trial.integrity, 'recorded-bytes-match', label)
      assert.equal(after.store.releaseFloor, 9, label)
      assert.notEqual(after.store.attempt!.phase, 'verified', label)
      assert.deepEqual(real.readFileSync(join(run.reference.directory, 'host-slots', good.id, 'image.bin')), Buffer.from(image), label)
      const state = `${after.store.attempt!.phase}/${trial?.phase ?? 'none'}`
      states[state] = (states[state] ?? 0) + 1

      await assert.rejects(rollbackRuntimeFirmwareSlot({ ...run.reference, repository: source, clock, project }), /recovery/, label)
      const recovered = await recoverRuntimeTrustStore(run.reference)
      assert.equal(recovered.releaseFloor, 9, label)
      if (trial && (trial.phase === 'selected' || trial.phase === 'running')) {
        await assert.rejects(trialRuntimeFirmwareCandidate({ ...run.reference, repository: source, clock, project, candidateId }), /explicit recovery/, label)
        assert.equal((await abandonRuntimeFirmwareTrial({ ...run.reference, trialId: trial.id })).knownGood!.id, good.id, label)
      }
      // Recovery never promotes. A new confirmation needs another real run of the runtime.
      const fresh = confirmed ? await rollbackRuntimeFirmwareSlot({ ...run.reference, repository: source, clock, project })
        : await trialRuntimeFirmwareCandidate({ ...run.reference, repository: source, clock, project, candidateId })
      assert.equal(fresh.knownGood!.description.releaseSequence, 9, label)
      assert.notEqual(fresh.knownGood!.id, after.knownGood!.id, label)
      assert.notEqual(fresh.knownGood!.health!.bootId, after.knownGood!.health!.bootId, label)
      covered.add(`${operation.kind}: ${operation.name}`)
      refused++
      await real.promises.rm(run.reference.directory, { recursive: true, force: true })
    }
  }
  return { evidence: 'host-injected-trial-errors', operations: clean.recorded.length, transcript: transcript.length, covered: [...covered], refused, states, physicalDeploymentAllowed: false }
}

if (import.meta.main) {
  const half = process.argv[3]
  if (process.argv.length !== 4 || half !== 'single' && half !== 'persistent') throw new Error('Use host-slot-faults.ts NEW_DIRECTORY single|persistent')
  console.log(JSON.stringify(await qualifyHostSlotFaults(resolve(process.argv[2]!), half)))
}
