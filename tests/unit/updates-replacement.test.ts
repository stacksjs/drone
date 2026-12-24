import { afterEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { command } from '@stacksjs/testing'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { enrollRuntimeTrust } from '../../resources/functions/drone/updates/enrollment'
import { abandonRuntimeFirmwareTrial, continueRuntimeTrustMaintenance, createRuntimeTrustStore, inspectRuntimeFirmwareCandidates, inspectRuntimeFirmwareSlots, inspectRuntimeTrustStore, recoverRuntimeTrustStore, refreshRuntimeTrustStore, replaceRuntimeTrustStore, reserveRuntimeFirmwareCandidate, retireRuntimeFirmwareCandidate } from '../../resources/functions/drone/updates/store'
import { maintenanceScenario } from '../fixtures/updates/maintenance-scenario'
import { platform, repository, signer, target } from '../fixtures/updates/repository'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
const clock = (at = '2030-06-01T00:00:00Z') => ({ source: 'test-clock', read: () => new Date(at) })
const id = 'a'.repeat(32)

async function enrolled(root: string, name: string, options: Parameters<typeof repository>[1] = {}, policy: { platform?: 'host-neutral-bench-v1', minimumReleaseSequence?: number } = {}) {
  const source = join(root, `${name}-repository`), signed = await repository(source, options), enrollmentDirectory = join(root, `${name}-enrollment`)
  const { enrollmentSha256 } = enrollRuntimeTrust({ target, platform: policy.platform ?? platform, trustedRootSha256: signed.rootSha256, minimumReleaseSequence: policy.minimumReleaseSequence ?? 1, trustedRoot: signed.rootPath, output: enrollmentDirectory })
  return { source, signed, trust: { enrollmentDirectory, enrollmentSha256 } }
}
/** A verified store at release 9 whose clock floor is 2030-01-01, and an unrelated new root. */
async function setup(next: Parameters<typeof repository>[1] = { custom: { releaseSequence: 10 } }) {
  const root = await mkdtemp(join(tmpdir(), 'drone-update-replace-')); roots.push(root)
  const old = await enrolled(root, 'old', { custom: { releaseSequence: 9 } }), directory = join(root, 'old-store')
  const { storeSha256 } = await createRuntimeTrustStore({ ...old.trust, output: directory }), reference = { ...old.trust, directory, storeSha256 }
  const before = await refreshRuntimeTrustStore({ ...reference, repository: old.source, clock: clock('2030-01-01T00:00:00Z') })
  const fresh = await enrolled(root, 'new', next), output = join(root, 'new-store')
  const options = { ...reference, replacement: fresh.trust, output, acknowledgeReplacedTrust: true as const }
  return { root, old, reference, before, fresh, output, options }
}

test('a replacement keeps the release and clock floors and closes the old store', async () => {
  const item = await setup(), created = await replaceRuntimeTrustStore(item.options), next = { ...item.fresh.trust, directory: item.output, storeSha256: created.storeSha256 }
  expect(created).toMatchObject({ generation: 0, releaseFloor: 9, clockFloorMs: Date.parse('2030-01-01T00:00:00Z'), attempt: null, successor: null, physicalDeploymentAllowed: false })
  expect(created.predecessor).toEqual({ storeId: item.before.storeId, storeSha256: item.reference.storeSha256, enrollmentSha256: item.reference.enrollmentSha256, releaseFloor: 9, clockFloorMs: item.before.clockFloorMs, unresolvedAttemptId: null })
  // Only the link to the replacement is new in the old store.
  expect(await inspectRuntimeTrustStore(item.reference)).toEqual({ ...item.before, capacity: { ...item.before.capacity, databasePages: { used: expect.any(Number) as number, limit: 32768 } }, successor: { storeId: created.storeId, storeSha256: created.storeSha256, enrollmentSha256: item.fresh.trust.enrollmentSha256 } })
  await expect(refreshRuntimeTrustStore({ ...next, repository: item.fresh.source, clock: clock('2029-12-31T23:59:59Z') })).rejects.toThrow('reversed update clock')
  expect(await refreshRuntimeTrustStore({ ...next, repository: item.fresh.source, clock: clock() })).toMatchObject({ releaseFloor: 10, attempt: { phase: 'verified' }, predecessor: created.predecessor })
  const reserved = await reserveRuntimeFirmwareCandidate({ ...next, repository: item.fresh.source, clock: clock() })
  expect(reserved).toMatchObject({ stateFormat: 2, candidate: { phase: 'prepared', integrity: 'recorded-bytes-match' } })
})

test('a new root cannot bring back a release below the old floor, and a higher enrolled floor wins', async () => {
  const item = await setup({ custom: { releaseSequence: 8 } }), created = await replaceRuntimeTrustStore(item.options)
  const next = { ...item.fresh.trust, directory: item.output, storeSha256: created.storeSha256 }
  await expect(refreshRuntimeTrustStore({ ...next, repository: item.fresh.source, clock: clock() })).rejects.toThrow()
  expect(await inspectRuntimeTrustStore(next)).toMatchObject({ releaseFloor: 9, attempt: { phase: 'maintenance' } })
  // The replacement can itself be replaced, and the record of the unfinished attempt stays.
  const third = await enrolled(item.root, 'third', {}, { minimumReleaseSequence: 20 }), stuck = (await inspectRuntimeTrustStore(next)).attempt!.id
  const last = await replaceRuntimeTrustStore({ ...next, replacement: third.trust, output: join(item.root, 'third-store'), acknowledgeReplacedTrust: true, unresolvedAttemptId: stuck })
  expect(last).toMatchObject({ releaseFloor: 20, clockFloorMs: Date.parse('2030-06-01T00:00:00Z'), predecessor: { releaseFloor: 9, unresolvedAttemptId: stuck } })
})

test('a closed store can be inspected but never changed again', async () => {
  const item = await setup()
  await replaceRuntimeTrustStore(item.options)
  const refresh = { ...item.reference, repository: item.old.source, clock: clock() }
  for (const change of [
    () => refreshRuntimeTrustStore(refresh), () => recoverRuntimeTrustStore(item.reference), () => reserveRuntimeFirmwareCandidate(refresh),
    () => continueRuntimeTrustMaintenance({ ...refresh, previousAttemptId: id, acknowledgeUnresolvedInputs: true }),
    () => retireRuntimeFirmwareCandidate({ ...item.reference, candidateId: id }), () => abandonRuntimeFirmwareTrial({ ...item.reference, trialId: id }),
    () => replaceRuntimeTrustStore({ ...item.options, output: join(item.root, 'second') }),
  ]) await expect(change()).rejects.toThrow('replaced and is closed')
  expect(await readdir(item.root)).not.toContain('second')
  expect((await inspectRuntimeFirmwareCandidates(item.reference)).stateFormat).toBe(5)
  expect((await inspectRuntimeFirmwareSlots(item.reference)).stateFormat).toBe(5)
})

test('no key of the old store can return, in any role or encoding', async () => {
  const item = await setup(), keys = item.old.signed.keys
  // A targets key that the old store has already revoked is still refused.
  await item.old.signed.publish({ image: item.old.signed.image, version: 2, custom: { releaseSequence: 9 }, rotateTargets: true })
  await refreshRuntimeTrustStore({ ...item.reference, repository: item.old.source, clock: clock() })
  const reused = {
    root: { root: keys.root }, timestamp: { timestamp: keys.timestamp }, moved: { targets: keys.snapshot }, revoked: { root: keys.targets },
    encoded: { root: signer(false, keys.root.pair, true) },
  }
  expect(reused.encoded.root.key.keyID).not.toBe(keys.root.key.keyID)
  for (const [name, replaced] of Object.entries(reused)) {
    const next = await enrolled(item.root, name, { keys: replaced }), output = join(item.root, `${name}-store`)
    await expect(replaceRuntimeTrustStore({ ...item.options, replacement: next.trust, output }), name).rejects.toThrow('reuses a key')
    expect(await readdir(item.root)).not.toContain(`${name}-store`)
  }
  expect((await inspectRuntimeTrustStore(item.reference)).successor).toBeNull()
})

test('a pending attempt must be recovered first and a stuck one must be named exactly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'drone-update-replace-')); roots.push(root)
  const stuck = await maintenanceScenario(root), fresh = await enrolled(root, 'new')
  const options = { ...stuck.reference, replacement: fresh.trust, output: join(root, 'new-store'), acknowledgeReplacedTrust: true as const }
  for (const unresolvedAttemptId of [undefined, id]) await expect(replaceRuntimeTrustStore({ ...options, unresolvedAttemptId })).rejects.toThrow('Exact unresolved')
  const db = new Database(join(stuck.reference.directory, 'state.sqlite'))
  const phase = (value: string) => db.query('UPDATE attempts SET phase = ? WHERE id = ?').run(value, stuck.failed.attempt!.id)
  try { phase('pending'); await expect(replaceRuntimeTrustStore({ ...options, unresolvedAttemptId: stuck.failed.attempt!.id })).rejects.toThrow('Recover the pending'); phase('maintenance') }
  finally { db.close() }
  expect((await replaceRuntimeTrustStore({ ...options, unresolvedAttemptId: stuck.failed.attempt!.id })).predecessor).toMatchObject({ releaseFloor: 9, unresolvedAttemptId: stuck.failed.attempt!.id })
  const item = await setup()
  await expect(replaceRuntimeTrustStore({ ...item.options, unresolvedAttemptId: id })).rejects.toThrow('Exact unresolved')
})

test('wrong platforms, unclear requests and unsafe outputs change nothing', async () => {
  const item = await setup(), host = await enrolled(item.root, 'host', {}, { platform: 'host-neutral-bench-v1' })
  await expect(replaceRuntimeTrustStore({ ...item.options, replacement: host.trust })).rejects.toThrow('same platform')
  // @ts-expect-error Exercise a caller that did not acknowledge.
  await expect(replaceRuntimeTrustStore({ ...item.options, acknowledgeReplacedTrust: false })).rejects.toThrow('acknowledgement')
  await expect(replaceRuntimeTrustStore({ ...item.options, output: join(item.reference.directory, 'inside') })).rejects.toThrow('separate')
  await expect(replaceRuntimeTrustStore({ ...item.options, output: item.fresh.source })).rejects.toThrow()
  await expect(replaceRuntimeTrustStore({ ...item.options, replacement: { ...item.fresh.trust, enrollmentSha256: '0'.repeat(64) } })).rejects.toThrow('independent pin')
  expect(await inspectRuntimeTrustStore(item.reference)).toEqual(item.before)
})

test('carried floors cannot be lowered in either file', async () => {
  const item = await setup(), created = await replaceRuntimeTrustStore(item.options), next = { ...item.fresh.trust, directory: item.output, storeSha256: created.storeSha256 }
  const path = join(item.output, 'store.json'), original = await readFile(path, 'utf8')
  await writeFile(path, original.replace('"releaseFloor":9', '"releaseFloor":1'))
  await expect(inspectRuntimeTrustStore(next)).rejects.toThrow('pin mismatch')
  await writeFile(path, original)
  const db = new Database(join(item.output, 'state.sqlite'))
  try {
    for (const [change, restore] of [['release_floor = 8', 'release_floor = 9'], ['clock_floor_ms = 0', `clock_floor_ms = ${item.before.clockFloorMs}`]]) {
      db.exec(`UPDATE store_state SET ${change}`)
      await expect(inspectRuntimeTrustStore(next)).rejects.toThrow('Inconsistent update-store floors')
      db.exec(`UPDATE store_state SET ${restore}`)
    }
  }
  finally { db.close() }
  expect(await inspectRuntimeTrustStore(next)).toEqual(created)
})

test('a killed process leaves either the old store usable or the replacement complete', async () => {
  for (const cut of ['replacement-created', 'predecessor-closed'] as const) {
    const item = await setup(), input = join(item.root, 'worker.json')
    await writeFile(input, JSON.stringify({ cut, options: item.options }))
    const child = Bun.spawn([process.execPath, '--no-env-file', resolve(import.meta.dir, '../fixtures/updates/replace-worker.ts'), input], { stdout: 'ignore', stderr: 'pipe', timeout: 20000, killSignal: 'SIGTERM' })
    const stderr = await new Response(child.stderr).text(); await child.exited
    expect({ signal: child.signalCode, stderr }).toEqual({ signal: 'SIGKILL', stderr: '' })
    const old = await inspectRuntimeTrustStore(item.reference)
    if (cut === 'replacement-created') {
      expect(old).toEqual(item.before)
      expect((await replaceRuntimeTrustStore({ ...item.options, output: join(item.root, 'retry') })).releaseFloor).toBe(9)
    }
    else {
      // The operator never saw the new pin, but the closed store still names it.
      const next = await inspectRuntimeTrustStore({ ...item.fresh.trust, directory: item.output, storeSha256: old.successor!.storeSha256 })
      expect(next).toMatchObject({ storeId: old.successor!.storeId, releaseFloor: 9 })
    }
  }
}, 60000)

test('the native command needs its acknowledgement and prints the new pinned store', async () => {
  const item = await setup()
  const flags = ['updates:replace', item.reference.directory, '--enrollment', item.reference.enrollmentDirectory, '--enrollment-sha256', item.reference.enrollmentSha256, '--store-sha256', item.reference.storeSha256, '--new-enrollment', item.fresh.trust.enrollmentDirectory, '--new-enrollment-sha256', item.fresh.trust.enrollmentSha256, '--output', item.output]
  const refused = await command(flags).withTimeout(20000)
  expect([refused.exitCode, refused.stdout]).toEqual([1, ''])
  const result = await command([...flags, '--acknowledge-replaced-trust']).withTimeout(20000)
  expect(result.exitCode).toBe(0)
  expect(JSON.parse(result.stdout)).toMatchObject({ releaseFloor: 9, predecessor: { storeId: item.before.storeId }, physicalDeploymentAllowed: false })
}, 60000)
