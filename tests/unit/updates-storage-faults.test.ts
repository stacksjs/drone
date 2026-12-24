import { afterEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runBoundedHostProcess } from '../../resources/functions/host/process'
import { enrollRuntimeTrust } from '../../resources/functions/drone/updates/enrollment'
import { continueRuntimeTrustMaintenance, createRuntimeTrustStore, inspectRuntimeTrustStore, recoverRuntimeTrustStore, refreshRuntimeTrustStore } from '../../resources/functions/drone/updates/store'
import { platform, repository, target } from '../fixtures/updates/repository'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
async function campaign(name: string, args: string[] = [], timeoutMs = 90000) {
  const root = await mkdtemp(join(tmpdir(), `drone-update-${name}-`)); roots.push(root)
  const result = await runBoundedHostProcess([process.execPath, '--no-env-file', `tests/fixtures/updates/${name}.ts`, join(root, 'run'), ...args], { cwd: process.cwd(), env: process.env, timeoutMs, stdoutBytes: 16384, stderrBytes: 65536, label: `Update ${name} campaign` })
  if (result.exitCode !== 0) throw new Error(result.stderr)
  return JSON.parse(result.stdout)
}

test('an error at any file operation of a reservation keeps its cause, lowers nothing and can be recovered', async () => {
  const result = await campaign('file-faults')
  expect(result.operations.write).toBeGreaterThanOrEqual(8)
  expect(result.operations.sync).toBeGreaterThanOrEqual(20)
  // Every write also continues correctly after a short write.
  expect(result.completed).toBe(result.operations.write)
  expect(result.refused).toBe(4 * result.operations.write + 2 * (result.operations.mkdir + result.operations.sync))
}, 100_000)

test('a database that cannot grow stops the reservation at each page and can be recovered', async () => {
  const result = await campaign('database-faults')
  expect(result.refused).toBe(result.completedPages - result.initialPages)
  expect(result.refused).toBeGreaterThan(0)
}, 100_000)

test('an error at any storage step of a move, replacement, recovery or continuation leaves a usable store', async () => {
  const result = await campaign('successor-faults')
  for (const kind of ['move', 'replace']) {
    const { operations, open, closed } = result[kind]
    for (const step of ['mkdir', 'write', 'sync', 'statement', 'commit']) expect(operations[step], `${kind} ${step}`).toBeGreaterThan(0)
    // Only the closing commit can succeed without its reply.
    expect([open, closed]).toEqual([operations.mkdir + 4 * operations.write + operations.sync + operations.statement + 2 * operations.commit - 1, 1])
  }
  // Recovery and an explicit continuation can fail at any step too. Neither lowers a floor or blocks another try.
  for (const kind of ['recover', 'maintain']) {
    const { operations, refused } = result[kind]
    expect(operations.statement, kind).toBeGreaterThan(0)
    expect(refused).toBe(operations.mkdir + operations.write + operations.sync + operations.statement + 2 * operations.commit)
  }
}, 100_000)

for (const [half, states] of [
  // A recorded failure, and a confirmation that committed before its reply was lost.
  ['single', ['maintenance/failed', 'maintenance/confirmed']],
  // Storage that stays broken cannot even record the failure, so the trial is left open for explicit recovery.
  ['persistent', ['pending/none', 'pending/selected', 'pending/running', 'pending/confirmed']],
] as const) test(`a ${half} storage error at any write of a host trial keeps the known-good image until a real confirmation commits`, async () => {
  const result = await campaign('host-slot-faults', [half], 120_000)
  expect(result.transcript).toBe(214)
  for (const write of ['INSERT INTO host_slots', 'INSERT INTO host_inputs', "SET phase = 'running'", 'SET installed_id', 'SET checked_ms', 'SET clock_floor_ms', "SET phase = 'confirmed'", 'SET good_id', "SET phase = 'retired'", "SET phase = 'verified'", 'mkdir', 'write: image', 'sync', 'commit']) expect(result.covered.some((item: string) => item.includes(write)), write).toBe(true)
  // Three runtime messages stand for the 214. The single half also loses the reply to each of the three commits.
  expect(result.refused).toBe(result.operations - result.transcript + 3 + (half === 'single' ? 3 : 0))
  for (const state of states) expect(result.states[state], state).toBeGreaterThan(0)
}, 130_000)

test('a damaged maintenance handoff closes the store instead of hiding the unresolved attempt', async () => {
  const root = await mkdtemp(join(tmpdir(), 'drone-update-handoff-')); roots.push(root)
  const source = join(root, 'repository'), signed = await repository(source, { custom: { releaseSequence: 9 } }), enrollmentDirectory = join(root, 'enrollment')
  const { enrollmentSha256 } = enrollRuntimeTrust({ target, platform, trustedRootSha256: signed.rootSha256, minimumReleaseSequence: 7, trustedRoot: signed.rootPath, output: enrollmentDirectory })
  const { storeSha256 } = await createRuntimeTrustStore({ enrollmentDirectory, enrollmentSha256, output: join(root, 'store') })
  const reference = { directory: join(root, 'store'), enrollmentDirectory, enrollmentSha256, storeSha256 }, clock = { source: 'handoff-clock', read: () => new Date('2030-01-01T00:00:00Z') }
  await refreshRuntimeTrustStore({ ...reference, repository: source, clock })
  await signed.publish({ image: signed.image, version: 2, custom: { releaseSequence: 9 }, badTargetsSignature: true })
  await expect(refreshRuntimeTrustStore({ ...reference, repository: source, clock })).rejects.toThrow()
  const failed = await inspectRuntimeTrustStore(reference)
  await signed.publish({ image: signed.image, version: 3, custom: { releaseSequence: 9 }, rotateTargets: true })
  const fresh = await continueRuntimeTrustMaintenance({ ...reference, repository: source, clock, previousAttemptId: failed.attempt!.id, acknowledgeUnresolvedInputs: true })
  expect(fresh.maintenanceHandoffs).toHaveLength(1)

  for (const [name, statement, message] of [
    ['removed', 'DELETE FROM maintenance_handoffs', 'Inconsistent update-store floors or attempts'],
    ['reversed', 'UPDATE maintenance_handoffs SET previous_attempt_id = next_attempt_id, next_attempt_id = previous_attempt_id', 'Invalid retained maintenance handoff'],
    ['moved back', 'UPDATE maintenance_handoffs SET generation = 0', 'Invalid retained maintenance handoff'],
    ['resolved', "UPDATE attempts SET phase = 'verified', accepted_release = 9 WHERE id = (SELECT previous_attempt_id FROM maintenance_handoffs)", 'Invalid retained maintenance handoff'],
    ['orphaned', "PRAGMA foreign_keys=OFF; UPDATE maintenance_handoffs SET previous_attempt_id = 'missing'", 'Invalid update-store database integrity or version'],
  ] as const) {
    const directory = join(root, name.replace(' ', '-')), copy = { ...reference, directory }
    await cp(reference.directory, directory, { recursive: true })
    const db = new Database(join(directory, 'state.sqlite')); db.exec(statement); db.close()
    await expect(inspectRuntimeTrustStore(copy), name).rejects.toThrow(message)
    await expect(recoverRuntimeTrustStore(copy), name).rejects.toThrow()
    await expect(refreshRuntimeTrustStore({ ...copy, repository: source, clock }), name).rejects.toThrow()
  }
  expect(await inspectRuntimeTrustStore(reference)).toEqual(fresh)
})
