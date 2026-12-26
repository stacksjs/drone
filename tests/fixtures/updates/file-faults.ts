import { mock } from 'bun:test'
import assert from 'node:assert/strict'
import * as filesystem from 'node:fs'
import { cp, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { platform, repository, target } from './repository'
import { storageErrorCodes } from './storage-errors'

/**
 * Fails each file operation of a real candidate reservation in turn. Runs as its own process, because
 * the replaced `node:fs` would reach every other test. SQLite writes do not pass through `node:fs`;
 * `database-faults.ts` covers those with a real file size limit.
 */
type Operation = 'mkdir' | 'write' | 'sync'
type Fault = 'ENOSPC' | 'EDQUOT' | 'EIO' | 'no-progress' | 'short'
const real = { ...filesystem }
let armed: { at: number, fault: Fault } | null = null, calls: Operation[] = []

/** True when this call is the one to fail. Every call is counted, so a clean run lists all of them. */
function due(operation: Operation) { calls.push(operation); return armed?.at === calls.length - 1 }
function failure() { return Object.assign(new Error(`${armed!.fault}: injected storage failure`), { code: armed!.fault }) }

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
      if (armed!.fault === 'short') return real.writeSync(fd, bytes, offset, Math.max(1, half))
      // A device that fills up keeps the bytes it already accepted.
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

const { enrollRuntimeTrust } = await import('../../../resources/functions/drone/updates/enrollment')
const { createRuntimeTrustStore, inspectRuntimeFirmwareCandidates, recoverRuntimeTrustStore, reserveRuntimeFirmwareCandidate, retireRuntimeFirmwareCandidate } = await import('../../../resources/functions/drone/updates/store')

const clock = { source: 'independent-file-fault-clock', read: () => new Date('2030-01-01T00:00:00Z') }

export async function qualifyFileFaults(directory: string) {
  await mkdir(directory, { mode: 0o700 })
  const scratch = join(directory, 'tmp'); await mkdir(scratch, { mode: 0o700 })
  const previousTmpdir = process.env.TMPDIR
  process.env.TMPDIR = scratch
  try {
  const source = join(directory, 'repository'), fixture = await repository(source, { custom: { releaseSequence: 9 } }), enrollmentDirectory = join(directory, 'enrollment')
  const { enrollmentSha256 } = enrollRuntimeTrust({ target, platform, trustedRootSha256: fixture.rootSha256, minimumReleaseSequence: 7, trustedRoot: fixture.rootPath, output: enrollmentDirectory })
  const template = join(directory, 'template'), { storeSha256 } = await createRuntimeTrustStore({ enrollmentDirectory, enrollmentSha256, output: template })

  async function attempt(name: string, fault: typeof armed) {
    const store = join(directory, name); await cp(template, store, { recursive: true })
    const reference = { enrollmentDirectory, enrollmentSha256, directory: store, storeSha256 }
    const reserve = () => reserveRuntimeFirmwareCandidate({ ...reference, repository: source, clock })
    calls = []; armed = fault
    const outcome = await reserve().then(value => ({ value, error: null }), (error: unknown) => ({ value: null, error }))
    const operations = calls
    armed = null
    return { reference, reserve, outcome, operations }
  }

  const clean = await attempt('clean', null)
  assert.equal(clean.outcome.value?.candidate?.integrity, 'recorded-bytes-match')
  const operations = clean.operations, states: Record<string, number> = {}
  let refused = 0, completed = 0
  for (const [at, operation] of operations.entries()) {
    const faults: Fault[] = operation === 'write' ? ['ENOSPC', 'EDQUOT', 'EIO', 'no-progress', 'short'] : ['ENOSPC', 'EIO']
    for (const fault of faults) {
      const label = `${operation} ${at} ${fault}`, run = await attempt(`fault-${at}-${fault}`, { at, fault })
      assert.deepEqual(real.readdirSync(scratch), [], `${label} must not leave a working cache`)
      const after = await inspectRuntimeFirmwareCandidates(run.reference)
      if (fault === 'short') {
        // A short write is ordinary. The remainder must follow and the result must be complete.
        assert.equal(after.candidate?.integrity, 'recorded-bytes-match', label); assert.equal(run.outcome.error, null, label)
        completed++
        continue
      }
      assert.ok(run.outcome.error, `${label} must be reported`)
      if (fault !== 'no-progress') assert.ok(storageErrorCodes(run.outcome.error).includes(fault), `${label} must keep its cause`)
      // A reservation may be left behind, but never one that claims complete bytes.
      assert.ok(after.candidate === null || after.candidate.phase === 'reserved' && after.candidate.integrity === 'incomplete', label)
      assert.notEqual(after.store.attempt?.phase, 'verified', label)
      assert.ok(after.store.releaseFloor >= 7 && after.store.generation >= 0, label)
      const state = `${after.store.attempt?.phase ?? 'not-started'}/${after.candidate?.phase ?? 'none'}`
      states[state] = (states[state] ?? 0) + 1
      if (after.store.attempt) {
        await assert.rejects(run.reserve(), /requires recovery|explicit retirement/, label)
        const recovered = await recoverRuntimeTrustStore(run.reference)
        assert.ok(recovered.releaseFloor >= after.store.releaseFloor && recovered.generation >= after.store.generation, label)
      }
      if (after.candidate) await retireRuntimeFirmwareCandidate({ ...run.reference, candidateId: after.candidate.id })
      const fresh = await run.reserve()
      assert.equal(fresh.candidate?.integrity, 'recorded-bytes-match', label); assert.equal(fresh.store.releaseFloor, 9, label)
      assert.deepEqual(real.readFileSync(join(fresh.candidate!.directory, 'image.bin')), fixture.image, label)
      refused++
    }
  }
  const count = (name: Operation) => operations.filter(item => item === name).length
  return { evidence: 'host-injected-file-errors', operations: { mkdir: count('mkdir'), write: count('write'), sync: count('sync') }, refused, completed, states, physicalDeploymentAllowed: false }
  }
  finally {
    if (previousTmpdir === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previousTmpdir
  }
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error('Use file-faults.ts NEW_DIRECTORY')
  console.log(JSON.stringify(await qualifyFileFaults(resolve(process.argv[2]!))))
}
