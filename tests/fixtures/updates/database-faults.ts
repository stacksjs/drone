import assert from 'node:assert/strict'
import { mkdir, readFile, stat, writeFile, cp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { runBoundedHostProcess } from '../../../resources/functions/host/process'
import { enrollRuntimeTrust } from '../../../resources/functions/drone/updates/enrollment'
import { createRuntimeTrustStore, inspectRuntimeFirmwareCandidates, recoverRuntimeTrustStore, reserveRuntimeFirmwareCandidate, retireRuntimeFirmwareCandidate } from '../../../resources/functions/drone/updates/store'
import { platform, repository, target } from './repository'
import { storageErrorCodes } from './storage-errors'

/**
 * Stops the update database from growing at every page boundary a real reservation crosses. The limit is
 * the operating system's own file size limit on a child process, so SQLite sees a genuine write failure.
 */
const clock = { source: 'independent-database-fault-clock', read: () => new Date('2030-01-01T00:00:00Z') }
const pageBytes = 4096
type Reference = Parameters<typeof inspectRuntimeFirmwareCandidates>[0]

/** Shells disagree on the block behind `ulimit -f` (512 or 1024 bytes), so measure it with one block. */
async function limitBlock(directory: string) {
  const probe = join(directory, 'limit-probe')
  await runBoundedHostProcess(['/bin/sh', '-c', `trap '' XFSZ; ulimit -f 1; head -c 8192 /dev/zero > "$0" 2>/dev/null; exit 0`, probe], { cwd: directory, env: process.env, timeoutMs: 5000, stdoutBytes: 256, stderrBytes: 256, label: 'File size limit probe' })
  const bytes = (await stat(probe)).size
  assert.ok(bytes === 512 || bytes === 1024, `Unknown file size limit block: ${bytes}`)
  return bytes
}

async function worker(path: string) {
  const { reference, source } = JSON.parse(await readFile(path, 'utf8')) as { reference: Reference, source: string }
  try { await reserveRuntimeFirmwareCandidate({ ...reference, repository: source, clock }); console.log(JSON.stringify({ completed: true })) }
  catch (error) { console.log(JSON.stringify({ completed: false, codes: storageErrorCodes(error) })) }
}

export async function qualifyDatabaseFaults(directory: string) {
  await mkdir(directory, { mode: 0o700 })
  const source = join(directory, 'repository'), fixture = await repository(source, { custom: { releaseSequence: 9 } }), enrollmentDirectory = join(directory, 'enrollment')
  const { enrollmentSha256 } = enrollRuntimeTrust({ target, platform, trustedRootSha256: fixture.rootSha256, minimumReleaseSequence: 7, trustedRoot: fixture.rootPath, output: enrollmentDirectory })
  const template = join(directory, 'template'), { storeSha256 } = await createRuntimeTrustStore({ enrollmentDirectory, enrollmentSha256, output: template })
  const initialBytes = (await stat(join(template, 'state.sqlite'))).size, states: Record<string, number> = {}
  const blockBytes = await limitBlock(directory)
  assert.equal(initialBytes % pageBytes, 0)
  let refused = 0
  for (let pages = initialBytes / pageBytes; ; pages++) {
    assert.ok(pages < 128, 'The reservation must finish once the database may grow enough')
    const root = join(directory, `pages-${pages}`), store = join(root, 'store'), input = join(root, 'worker.json')
    await mkdir(root, { mode: 0o700 }); await cp(template, store, { recursive: true })
    const reference = { enrollmentDirectory, enrollmentSha256, directory: store, storeSha256 }, reserve = () => reserveRuntimeFirmwareCandidate({ ...reference, repository: source, clock })
    await writeFile(input, JSON.stringify({ reference, source }), { mode: 0o600 })
    // `trap` leaves the write to fail instead of killing the process.
    const result = await runBoundedHostProcess(['/bin/sh', '-c', `trap '' XFSZ; ulimit -f ${pages * pageBytes / blockBytes} && exec "$0" "$@"`, process.execPath, '--no-env-file', import.meta.path, 'worker', input],
      { cwd: root, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }, timeoutMs: 20000, stdoutBytes: 4096, stderrBytes: 4096, label: `Update database limited to ${pages} pages` })
    assert.equal(result.exitCode, 0, result.stderr)
    const outcome = JSON.parse(result.stdout) as { completed: boolean, codes?: string[] }
    const grown = (await stat(join(store, 'state.sqlite'))).size
    assert.ok(grown <= pages * pageBytes)
    const after = await inspectRuntimeFirmwareCandidates(reference), label = `${pages} pages`
    if (outcome.completed) {
      assert.equal(after.candidate?.integrity, 'recorded-bytes-match'); assert.ok(refused > 0, 'At least one limit must interrupt the reservation')
      return { evidence: 'host-actual-file-size-limit', initialPages: initialBytes / pageBytes, completedPages: pages, refused, states, physicalDeploymentAllowed: false }
    }
    assert.ok(outcome.codes!.some(code => code.startsWith('SQLITE_')), `${label} must report the database: ${outcome.codes}`)
    assert.ok(after.candidate === null || after.candidate.phase === 'reserved' && after.candidate.integrity === 'incomplete', label)
    assert.notEqual(after.store.attempt?.phase, 'verified', label)
    assert.ok(after.store.releaseFloor >= 7, label)
    const state = `${after.store.attempt?.phase ?? 'not-started'}/${after.candidate?.phase ?? 'none'}`
    states[state] = (states[state] ?? 0) + 1
    if (after.store.attempt) {
      const recovered = await recoverRuntimeTrustStore(reference)
      assert.ok(recovered.releaseFloor >= after.store.releaseFloor && recovered.generation >= after.store.generation, label)
    }
    if (after.candidate) await retireRuntimeFirmwareCandidate({ ...reference, candidateId: after.candidate.id })
    const fresh = await reserve()
    assert.equal(fresh.candidate?.integrity, 'recorded-bytes-match', label); assert.equal(fresh.store.releaseFloor, 9, label)
    refused++
  }
}

if (import.meta.main) {
  if (process.argv.length === 4 && process.argv[2] === 'worker') await worker(process.argv[3]!)
  else if (process.argv.length === 3) console.log(JSON.stringify(await qualifyDatabaseFaults(resolve(process.argv[2]!))))
  else throw new Error('Use database-faults.ts NEW_DIRECTORY')
}
