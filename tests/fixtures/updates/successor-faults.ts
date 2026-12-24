import { mock } from 'bun:test'
import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import * as filesystem from 'node:fs'
import { cp, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { platform, repository, target } from './repository'
import { storageErrorCodes } from './storage-errors'

/**
 * Fails every storage step of moving, replacing, recovering and continuing a store in turn: files,
 * database statements and commits, including commits whose reply is lost. Runs as its own process, because the replaced
 * `node:fs` and database methods would reach other tests. All of these errors are injected.
 */
type Kind = 'mkdir' | 'write' | 'sync' | 'statement' | 'commit'
type Fault = 'ENOSPC' | 'EDQUOT' | 'EIO' | 'no-progress' | 'lost'
const real = { ...filesystem }
let armed: { at: number, fault: Fault } | null = null, recording = false, operations: Kind[] = []

function due(kind: Kind) {
  if (!recording) return false
  operations.push(kind)
  return armed !== null && armed.fault !== 'lost' && armed.at === operations.length - 1
}
function failure() { const code = armed!.fault === 'lost' ? 'EIO' : armed!.fault; return Object.assign(new Error(`${code}: injected storage failure`), { code }) }
const replaced = {
  ...real,
  mkdirSync(...args: Parameters<typeof real.mkdirSync>) {
    if (due('mkdir')) throw failure()
    return real.mkdirSync(...args)
  },
  writeSync(fd: number, bytes: Uint8Array, offset: number, length: number) {
    if (due('write')) {
      if (armed!.fault === 'no-progress') return 0
      const half = Math.floor(length / 2)
      if (half > 0) real.writeSync(fd, bytes, offset, half)
      throw failure()
    }
    return real.writeSync(fd, bytes, offset, length)
  },
  fsyncSync(fd: number) {
    if (due('sync')) throw failure()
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
      if (due('statement')) throw failure()
      return run.apply(statement, values)
    }
  }
  return statement
} as typeof query
Database.prototype.transaction = function (this: Database, body: (...values: unknown[]) => unknown) {
  let index = -1
  const execute = transaction.call(this, (...values: unknown[]) => {
    const value = body(...values)
    // Failing here makes SQLite roll the whole transaction back, as a failed commit does.
    if (due('commit')) throw failure()
    index = recording ? operations.length - 1 : -1
    return value
  })
  return (...values: unknown[]) => {
    const value = execute(...values)
    if (armed?.fault === 'lost' && index === armed.at) throw failure()
    return value
  }
} as typeof transaction

const { enrollRuntimeTrust } = await import('../../../resources/functions/drone/updates/enrollment')
const { continueRuntimeTrustMaintenance, createRuntimeTrustStore, inspectRuntimeFirmwareCandidates, moveRuntimeTrustStore, recoverRuntimeTrustStore, refreshRuntimeTrustStore, replaceRuntimeTrustStore, reserveRuntimeFirmwareCandidate } = await import('../../../resources/functions/drone/updates/store')
const clock = { source: 'independent-successor-fault-clock', read: () => new Date('2030-01-01T00:00:00Z') }

export async function qualifySuccessorFaults(directory: string) {
  await mkdir(directory, { mode: 0o700 })
  async function enrolled(name: string) {
    const source = join(directory, `${name}-repository`), fixture = await repository(source, { custom: { releaseSequence: 9 } }), enrollmentDirectory = join(directory, `${name}-enrollment`)
    const { enrollmentSha256 } = enrollRuntimeTrust({ target, platform, trustedRootSha256: fixture.rootSha256, minimumReleaseSequence: 7, trustedRoot: fixture.rootPath, output: enrollmentDirectory })
    return { source, fixture, trust: { enrollmentDirectory, enrollmentSha256 } }
  }
  const old = await enrolled('old'), next = await enrolled('next'), template = join(directory, 'template'), { storeSha256 } = await createRuntimeTrustStore({ ...old.trust, output: template })
  // A prepared candidate makes the move copy files as well as records.
  await reserveRuntimeFirmwareCandidate({ ...old.trust, directory: template, storeSha256, repository: old.source, clock })

  const tally = (recorded: Kind[]) => { const counts = { mkdir: 0, write: 0, sync: 0, statement: 0, commit: 0 }; for (const item of recorded) counts[item]++; return counts }
  const results: Record<string, { operations: Record<Kind, number>, open: number, closed: number }> = {}
  for (const kind of ['move', 'replace'] as const) {
    const run = (reference: Parameters<typeof inspectRuntimeFirmwareCandidates>[0], output: string) => kind === 'move'
      ? moveRuntimeTrustStore({ ...reference, output, acknowledgeClosedStore: true })
      : replaceRuntimeTrustStore({ ...reference, output, replacement: next.trust, acknowledgeReplacedTrust: true })
    const usable = async (output: string, pin: string, label: string) => {
      const trust = kind === 'move' ? old.trust : next.trust, reference = { ...trust, directory: output, storeSha256: pin }, state = await inspectRuntimeFirmwareCandidates(reference)
      assert.equal(state.candidate?.integrity, kind === 'move' ? 'recorded-bytes-match' : undefined, label)
      assert.equal(state.store.releaseFloor, 9, label); assert.equal(state.store.clockFloorMs, clock.read().getTime(), label); assert.equal(state.store.successor, null, label)
      return reference
    }
    async function attempt(name: string, fault: typeof armed) {
      const root = join(directory, `${kind}-${name}`), store = join(root, 'store'), output = join(root, 'next')
      await mkdir(root, { mode: 0o700 }); await cp(template, store, { recursive: true })
      const reference = { ...old.trust, directory: store, storeSha256 }, before = await inspectRuntimeFirmwareCandidates(reference)
      operations = []; armed = fault; recording = true
      const error = await run(reference, output).then(() => null, (reason: unknown) => reason)
      const recorded = operations
      recording = false; armed = null
      return { root, reference, output, before, error, recorded }
    }

    const clean = await attempt('clean', null)
    assert.equal(clean.error, null)
    let open = 0, closed = 0
    for (const [at, operation] of clean.recorded.entries()) {
      const faults: Fault[] = operation === 'write' ? ['ENOSPC', 'EDQUOT', 'EIO', 'no-progress'] : operation === 'commit' ? ['EIO', 'lost'] : ['EIO']
      for (const fault of faults) {
        const label = `${kind} ${operation} ${at} ${fault}`, result = await attempt(`${at}-${fault}`, { at, fault })
        assert.ok(result.error, `${label} must be reported`)
        if (fault !== 'no-progress') assert.ok(storageErrorCodes(result.error).includes(fault === 'lost' ? 'EIO' : fault), `${label} must keep its cause`)
        const after = await inspectRuntimeFirmwareCandidates(result.reference), { successor } = after.store
        if (successor) {
          // Only a closing commit whose reply was lost ends here. The next store must already be complete.
          assert.equal(fault, 'lost', label)
          await usable(result.output, successor.storeSha256, label); closed++
          continue
        }
        assert.deepEqual(after, result.before, `${label} must leave the old store unchanged`)
        const output = join(result.root, 'retry'), created = await run(result.reference, output), reference = await usable(output, created.storeSha256, label)
        if (kind === 'move') assert.equal((await refreshRuntimeTrustStore({ ...reference, repository: old.source, clock })).attempt!.phase, 'verified', label)
        open++
      }
    }
    results[kind] = { operations: tally(clean.recorded), open, closed }
  }

  // Interrupt a refresh once its snapshot was recorded but not yet verified, then fail its recovery or continuation.
  const stuck = join(directory, 'stuck'); await cp(template, stuck, { recursive: true })
  await old.fixture.publish({ image: old.fixture.image, version: 2, custom: { releaseSequence: 10 } })
  const interruption = Object.assign(new Error('Stop once the snapshot was recorded'), { code: 'STOPPED' }), stuckReference = { ...old.trust, directory: stuck, storeSha256 }
  await assert.rejects(refreshRuntimeTrustStore({ ...stuckReference, repository: old.source, clock, onProgress(event) { if (event.phase === 'input-committed' && event.ordinal === 2) throw interruption } }), (error: Error) => storageErrorCodes(error).includes('STOPPED'))
  const unresolved = (await inspectRuntimeFirmwareCandidates(stuckReference)).store
  assert.equal(unresolved.attempt?.phase, 'maintenance')
  const settled: Record<string, { operations: Record<Kind, number>, refused: number }> = {}
  for (const kind of ['recover', 'maintain'] as const) {
    async function attempt(name: string, fault: typeof armed) {
      const store = join(directory, `${kind}-${name}`); await cp(stuck, store, { recursive: true })
      const reference = { ...stuckReference, directory: store }
      operations = []; armed = fault; recording = true
      const error = await (kind === 'recover' ? recoverRuntimeTrustStore(reference) : continueRuntimeTrustMaintenance({ ...reference, repository: old.source, clock, previousAttemptId: unresolved.attempt!.id, acknowledgeUnresolvedInputs: true })).then(() => null, (reason: unknown) => reason)
      const recorded = operations
      recording = false; armed = null
      return { reference, error, recorded }
    }
    const clean = await attempt('clean', null); assert.equal(clean.error, null)
    let refused = 0
    for (const [at, operation] of clean.recorded.entries()) {
      for (const fault of (operation === 'commit' ? ['EIO', 'lost'] : ['EIO']) as Fault[]) {
        const label = `${kind} ${operation} ${at} ${fault}`, result = await attempt(`${at}-${fault}`, { at, fault })
        assert.ok(storageErrorCodes(result.error).includes('EIO'), `${label} must keep its cause`)
        const after = await inspectRuntimeFirmwareCandidates(result.reference)
        assert.ok(after.store.releaseFloor >= unresolved.releaseFloor && after.store.generation >= unresolved.generation && after.store.clockFloorMs >= unresolved.clockFloorMs, `${label} must not lower a floor`)
        assert.equal(after.candidate?.integrity, 'recorded-bytes-match', label)
        // Nothing is settled by a failure. A lost reply to the very last commit may have settled the attempt.
        if (['pending', 'maintenance'].includes(after.store.attempt!.phase)) await recoverRuntimeTrustStore(result.reference)
        else assert.ok(fault === 'lost' || operation === 'statement', label)
        const fresh = await refreshRuntimeTrustStore({ ...result.reference, repository: old.source, clock })
        assert.equal(fresh.attempt?.phase, 'verified', label); assert.equal(fresh.releaseFloor, 10, label)
        refused++
      }
    }
    settled[kind] = { operations: tally(clean.recorded), refused }
  }
  return { evidence: 'host-injected-successor-errors', ...results, ...settled, physicalDeploymentAllowed: false }
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error('Use successor-faults.ts NEW_DIRECTORY')
  console.log(JSON.stringify(await qualifySuccessorFaults(resolve(process.argv[2]!))))
}
