import { afterEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { command } from '@stacksjs/testing'
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildRuntime } from '../../resources/functions/drone/runtime/build'
import { enrollRuntimeTrust } from '../../resources/functions/drone/updates/enrollment'
import { createRuntimeTrustStore, inspectRuntimeFirmwareCandidates, inspectRuntimeFirmwareSlots, inspectRuntimeTrustStore, moveRuntimeTrustStore, recoverRuntimeTrustStore, refreshRuntimeTrustStore, replaceRuntimeTrustStore, reserveRuntimeFirmwareCandidate, retireRuntimeFirmwareCandidate, rollbackRuntimeFirmwareSlot, trialRuntimeFirmwareCandidate } from '../../resources/functions/drone/updates/store'
import { createHostSourceProject } from '../fixtures/updates/host-project'
import { maintenanceScenario } from '../fixtures/updates/maintenance-scenario'
import { platform, repository, signer, target } from '../fixtures/updates/repository'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
const clock = (at = '2030-06-01T00:00:00Z') => ({ source: 'test-clock', read: () => new Date(at) })
const early = '2030-01-01T00:00:00Z'
async function temporary() { const root = await mkdtemp(join(tmpdir(), 'drone-update-move-')); roots.push(root); return root }

/** A verified store at release 9 whose clock floor is 2030-01-01. */
async function setup() {
  const root = await temporary(), source = join(root, 'repository'), signed = await repository(source, { custom: { releaseSequence: 9 } }), enrollmentDirectory = join(root, 'enrollment'), directory = join(root, 'store')
  const { enrollmentSha256 } = enrollRuntimeTrust({ target, platform, trustedRootSha256: signed.rootSha256, minimumReleaseSequence: 1, trustedRoot: signed.rootPath, output: enrollmentDirectory })
  const trust = { enrollmentDirectory, enrollmentSha256 }, { storeSha256 } = await createRuntimeTrustStore({ ...trust, output: directory }), reference = { ...trust, directory, storeSha256 }
  const before = await refreshRuntimeTrustStore({ ...reference, repository: source, clock: clock(early) })
  const publish = (version: number, options: Omit<Parameters<typeof signed.publish>[0], 'image' | 'version'> = {}) => signed.publish({ image: signed.image, version, custom: { releaseSequence: 9 }, ...options })
  const output = join(root, 'moved')
  return { root, source, signed, publish, trust, reference, before, output, move: { ...reference, output, acknowledgeClosedStore: true as const } }
}
type Setup = Awaited<ReturnType<typeof setup>>
const moved = (item: { trust: Setup['trust'], output: string }, storeSha256: string) => ({ ...item.trust, directory: item.output, storeSha256 })
/** Settled history rows. Real refreshes would take minutes to reach the same limit. */
function fillAttempts(directory: string, limit = 256) {
  const db = new Database(join(directory, 'state.sqlite'), { strict: true })
  try {
    db.transaction(() => {
      const { count, generation } = db.query<{ count: number, generation: number }, []>('SELECT (SELECT count(*) FROM attempts) AS count, generation FROM store_state').get()!
      for (let index = count; index < limit; index++) db.query("INSERT INTO attempts VALUES(?, ?, ?, 'test-clock', 'recovered', NULL)").run(index.toString(16).padStart(32, '0'), generation, Date.parse(early))
    })()
  }
  finally { db.close() }
}

test('a store with a full attempt history continues in a new one with all its trust', async () => {
  const item = await setup()
  await item.publish(2, { rotateTargets: true })
  await refreshRuntimeTrustStore({ ...item.reference, repository: item.source, clock: clock() })
  fillAttempts(item.reference.directory)
  const full = await inspectRuntimeTrustStore(item.reference)
  expect(full.capacity.attempts).toEqual({ used: 256, limit: 256 })
  await expect(refreshRuntimeTrustStore({ ...item.reference, repository: item.source, clock: clock() })).rejects.toThrow('history limit reached')
  const created = await moveRuntimeTrustStore(item.move), next = moved(item, created.storeSha256)
  expect(created).toMatchObject({ epoch: full.epoch, releaseFloor: 9, clockFloorMs: full.clockFloorMs, metadata: full.metadata, attempt: null, successor: null, predecessor: { storeId: full.storeId, storeSha256: item.reference.storeSha256, enrollmentSha256: item.trust.enrollmentSha256, unresolvedAttemptId: null }, physicalDeploymentAllowed: false })
  expect(created.capacity.attempts.used).toBe(0)
  expect(created.carried).toMatchObject({ metadataRecords: created.retainedMetadataRecords, attempts: 0, hostSlots: 0 })
  expect(created.retainedMetadataRecords).toBeLessThan(full.retainedMetadataRecords)
  // The old store keeps its whole history. Only the link to the new store is added.
  expect(await inspectRuntimeTrustStore(item.reference)).toEqual({ ...full, capacity: { ...full.capacity, databasePages: { used: expect.any(Number) as number, limit: 32768 } }, successor: { storeId: created.storeId, storeSha256: created.storeSha256, enrollmentSha256: item.trust.enrollmentSha256 } })
  await expect(refreshRuntimeTrustStore({ ...item.reference, repository: item.source, clock: clock() })).rejects.toThrow('replaced and is closed')
  await expect(moveRuntimeTrustStore({ ...item.move, output: join(item.root, 'again') })).rejects.toThrow('replaced and is closed')
  // Carried versions and floors still reject replayed metadata and an earlier clock.
  await expect(refreshRuntimeTrustStore({ ...next, repository: item.source, clock: clock('2030-05-31T23:59:59Z') })).rejects.toThrow('reversed update clock')
  expect(await refreshRuntimeTrustStore({ ...next, repository: item.source, clock: clock() })).toMatchObject({ metadata: full.metadata, attempt: { phase: 'verified' } })
  await item.publish(1)
  await expect(refreshRuntimeTrustStore({ ...next, repository: item.source, clock: clock() })).rejects.toThrow()
  const stuck = await inspectRuntimeTrustStore(next)
  expect(stuck).toMatchObject({ metadata: full.metadata, attempt: { phase: 'maintenance' }, carried: created.carried })
  await recoverRuntimeTrustStore(next).catch(() => undefined)
  await item.publish(3, { custom: { releaseSequence: 11 } })
  const attempt = (await inspectRuntimeTrustStore(next)).attempt!
  // The store continues in the same way as any other, and can move again.
  const last = await moveRuntimeTrustStore({ ...next, output: join(item.root, 'last'), acknowledgeClosedStore: true, ...attempt.phase === 'maintenance' ? { unresolvedAttemptId: attempt.id } : {} })
  expect(await refreshRuntimeTrustStore({ ...item.trust, directory: join(item.root, 'last'), storeSha256: last.storeSha256, repository: item.source, clock: clock() })).toMatchObject({ releaseFloor: 11, predecessor: { storeId: created.storeId } })
}, 60000)

test('a database at its page limit can still close', async () => {
  for (const close of ['move', 'replace'] as const) {
    const item = await setup(), path = join(item.reference.directory, 'state.sqlite'), db = new Database(path, { strict: true })
    try {
      db.exec('PRAGMA max_page_count=32768')
      fillAttempts(item.reference.directory, 60)
      const attempts = db.query<{ id: string }, []>("SELECT id FROM attempts WHERE phase = 'recovered' ORDER BY rowid").all()
      let ordinal = 0
      for (let size = 512 * 1024; size > 0;) {
        try { db.query('INSERT INTO inputs VALUES(?, ?, ?, 200, zeroblob(?), ?)').run(attempts[ordinal % 58]!.id, Math.floor(ordinal / 58), 'fill.json', size, '0'.repeat(64)); ordinal++ }
        catch (error) { expect((error as { code: string }).code).toBe('SQLITE_FULL'); size = Math.floor(size / 2) }
      }
    }
    finally { db.close() }
    expect((await inspectRuntimeTrustStore(item.reference)).capacity.databasePages).toEqual({ used: 32768, limit: 32768 })
    await expect(refreshRuntimeTrustStore({ ...item.reference, repository: item.source, clock: clock() })).rejects.toThrow()
    // The refused refresh is recovered as usual, which needs no new page.
    expect((await recoverRuntimeTrustStore(item.reference)).attempt!.phase).toBe('recovered')
    if (close === 'move') {
      const created = await moveRuntimeTrustStore(item.move)
      expect(await refreshRuntimeTrustStore({ ...moved(item, created.storeSha256), repository: item.source, clock: clock() })).toMatchObject({ attempt: { phase: 'verified' } })
    }
    else {
      const source = join(item.root, 'new-repository'), signed = await repository(source), enrollmentDirectory = join(item.root, 'new-enrollment')
      const { enrollmentSha256 } = enrollRuntimeTrust({ target, platform, trustedRootSha256: signed.rootSha256, minimumReleaseSequence: 1, trustedRoot: signed.rootPath, output: enrollmentDirectory })
      expect((await replaceRuntimeTrustStore({ ...item.reference, replacement: { enrollmentDirectory, enrollmentSha256 }, output: item.output, acknowledgeReplacedTrust: true })).releaseFloor).toBe(9)
    }
    expect((await inspectRuntimeTrustStore(item.reference)).successor).not.toBeNull()
    expect((await readdir(item.reference.directory)).some(name => name.endsWith('-journal'))).toBe(false)
  }
}, 120000)

test('a key that only dropped metadata listed is still refused by a later replacement', async () => {
  const item = await setup(), delegate = signer()
  await item.publish(2, { delegate })
  await refreshRuntimeTrustStore({ ...item.reference, repository: item.source, clock: clock() })
  await item.publish(3)
  await refreshRuntimeTrustStore({ ...item.reference, repository: item.source, clock: clock() })
  const created = await moveRuntimeTrustStore(item.move), source = join(item.root, 'new-repository'), signed = await repository(source, { keys: { root: delegate } }), enrollmentDirectory = join(item.root, 'new-enrollment')
  const { enrollmentSha256 } = enrollRuntimeTrust({ target, platform, trustedRootSha256: signed.rootSha256, minimumReleaseSequence: 1, trustedRoot: signed.rootPath, output: enrollmentDirectory })
  await expect(replaceRuntimeTrustStore({ ...moved(item, created.storeSha256), replacement: { enrollmentDirectory, enrollmentSha256 }, output: join(item.root, 'replacement'), acknowledgeReplacedTrust: true })).rejects.toThrow('reuses a key')
})

test('unfinished work must be settled or named, and refusals leave the store open', async () => {
  const root = await temporary(), stuck = await maintenanceScenario(root), options = { ...stuck.reference, output: join(root, 'moved'), acknowledgeClosedStore: true as const }
  await expect(moveRuntimeTrustStore(options)).rejects.toThrow('Exact unresolved')
  await expect(moveRuntimeTrustStore({ ...options, unresolvedAttemptId: 'a'.repeat(32) })).rejects.toThrow('Exact unresolved')
  // @ts-expect-error Exercise a caller that did not acknowledge.
  await expect(moveRuntimeTrustStore({ ...options, acknowledgeClosedStore: false })).rejects.toThrow('acknowledgement')
  await expect(moveRuntimeTrustStore({ ...options, output: join(stuck.reference.directory, 'inside') })).rejects.toThrow('separate')
  const created = await moveRuntimeTrustStore({ ...options, unresolvedAttemptId: stuck.failed.attempt!.id })
  expect(created).toMatchObject({ metadata: stuck.failed.metadata, releaseFloor: 9, attempt: null, predecessor: { unresolvedAttemptId: stuck.failed.attempt!.id } })

  const item = await setup(), interruption = new Error('Stop before the image is complete')
  await expect(reserveRuntimeFirmwareCandidate({ ...item.reference, repository: item.source, clock: clock(), onProgress(event) { if (event.phase === 'candidate-reserved') throw interruption } })).rejects.toBe(interruption)
  await recoverRuntimeTrustStore(item.reference)
  await expect(moveRuntimeTrustStore(item.move)).rejects.toThrow('Retire the incomplete candidate')
  await retireRuntimeFirmwareCandidate({ ...item.reference, candidateId: (await inspectRuntimeFirmwareCandidates(item.reference)).candidate!.id })
  const prepared = (await reserveRuntimeFirmwareCandidate({ ...item.reference, repository: item.source, clock: clock() })).candidate!
  const image = join(prepared.directory, 'image.bin')
  await rename(image, join(item.root, 'image.bin'))
  await expect(moveRuntimeTrustStore(item.move)).rejects.toThrow('missing or damaged')
  expect(await readdir(item.root)).not.toContain('moved')
  await rename(join(item.root, 'image.bin'), image)
  const next = moved(item, (await moveRuntimeTrustStore(item.move)).storeSha256)
  const carried = (await inspectRuntimeFirmwareCandidates(next))
  expect(carried).toMatchObject({ retainedCandidates: 1, candidate: { id: prepared.id, phase: 'prepared', integrity: 'recorded-bytes-match', description: prepared.description } })
  // Retiring it later is normal use and does not break the pinned record.
  expect(await retireRuntimeFirmwareCandidate({ ...next, candidateId: prepared.id })).toMatchObject({ candidate: null, history: [{ phase: 'retired' }] })
  expect((await reserveRuntimeFirmwareCandidate({ ...next, repository: item.source, clock: clock() })).candidate!.id).not.toBe(prepared.id)
})

test('carried records cannot change without the pin noticing', async () => {
  const item = await setup(), created = await moveRuntimeTrustStore(item.move), next = moved(item, created.storeSha256)
  const db = new Database(join(item.output, 'state.sqlite'))
  try {
    for (const [change, restore] of [
      ['UPDATE metadata SET epoch = 1 WHERE generation = 1', 'UPDATE metadata SET epoch = 0 WHERE generation = 1'],
      ["INSERT INTO attempts VALUES('" + 'b'.repeat(32) + `', 0, ${Date.parse(early)}, 'test-clock', 'maintenance', NULL); INSERT INTO carried_attempts VALUES('` + 'b'.repeat(32) + "')", 'DELETE FROM carried_attempts; DELETE FROM attempts'],
    ]) {
      db.exec(change!)
      await expect(inspectRuntimeTrustStore(next)).rejects.toThrow('does not match its pin')
      db.exec(restore!)
    }
    db.exec('UPDATE store_state SET release_floor = 8')
    await expect(inspectRuntimeTrustStore(next)).rejects.toThrow('Inconsistent update-store floors')
    db.exec('UPDATE store_state SET release_floor = 9')
  }
  finally { db.close() }
  const path = join(item.output, 'store.json'), original = await readFile(path, 'utf8')
  await writeFile(path, original.replace('"attempts":0', '"attempts":1'))
  await expect(inspectRuntimeTrustStore(next)).rejects.toThrow('pin mismatch')
  await writeFile(path, original)
  expect(await inspectRuntimeTrustStore(next)).toEqual(created)
})

test('the known-good host image moves with its evidence and can still be rolled back to', async () => {
  const root = await temporary(), { project, sourceRevision } = await createHostSourceProject(root), build = await buildRuntime({ project }), image = new Uint8Array(await Bun.file(build.artifact).arrayBuffer())
  const source = join(root, 'repository'), signed = await repository(source, { image, custom: { platform: 'host-neutral-bench-v1', sourceRevision } }), enrollmentDirectory = join(root, 'enrollment')
  const { enrollmentSha256 } = enrollRuntimeTrust({ target, platform: 'host-neutral-bench-v1', trustedRootSha256: signed.rootSha256, minimumReleaseSequence: 7, trustedRoot: signed.rootPath, output: enrollmentDirectory })
  const trust = { enrollmentDirectory, enrollmentSha256 }, directory = join(root, 'store'), { storeSha256 } = await createRuntimeTrustStore({ ...trust, output: directory }), reference = { ...trust, directory, storeSha256 }, use = { repository: source, clock: clock(), project }
  const first = (await reserveRuntimeFirmwareCandidate({ ...reference, ...use })).candidate!, good = await trialRuntimeFirmwareCandidate({ ...reference, ...use, candidateId: first.id })
  // A later failed trial leaves a different image installed, and newer metadata follows the known-good view.
  await signed.publish({ image, version: 2 })
  const second = (await reserveRuntimeFirmwareCandidate({ ...reference, ...use })).candidate!, interruption = new Error('Stop during the second trial')
  await expect(trialRuntimeFirmwareCandidate({ ...reference, ...use, candidateId: second.id, onProgress(event) { if (event.phase === 'runtime-started') throw interruption } })).rejects.toBe(interruption)
  await recoverRuntimeTrustStore(reference)
  const before = await inspectRuntimeFirmwareSlots(reference), options = { ...reference, output: join(root, 'moved'), acknowledgeClosedStore: true as const }
  expect(before.installed!.id).not.toBe(before.knownGood!.id)

  const goodImage = join(directory, 'host-slots', good.knownGood!.id, 'image.bin')
  await writeFile(goodImage, Buffer.alloc(image.length, 0xFF))
  await expect(moveRuntimeTrustStore(options)).rejects.toThrow('missing or damaged')
  await writeFile(goodImage, image)

  const created = await moveRuntimeTrustStore(options), next = { ...trust, directory: options.output, storeSha256: created.storeSha256 }, after = await inspectRuntimeFirmwareSlots(next)
  expect(created.carried).toMatchObject({ attempts: 4, candidates: 2, hostSlots: 2 })
  expect([after.installed, after.knownGood]).toEqual([before.installed, before.knownGood])
  const rollback = await rollbackRuntimeFirmwareSlot({ ...next, ...use })
  expect(rollback).toMatchObject({ installed: { id: rollback.knownGood!.id }, knownGood: { candidateId: first.id, phase: 'confirmed', integrity: 'recorded-bytes-match' }, retainedSlots: 3 })
  expect(rollback.knownGood!.health!.bootId).not.toBe(before.knownGood!.health!.bootId)

  // An image that is already lost moves only on request, and is still reported as lost.
  await rm(join(options.output, 'host-slots', rollback.knownGood!.id), { recursive: true })
  const final = join(root, 'final'), again = { ...next, output: final, acknowledgeClosedStore: true as const }
  await expect(moveRuntimeTrustStore(again)).rejects.toThrow('missing or damaged')
  const last = { ...trust, directory: final, storeSha256: (await moveRuntimeTrustStore({ ...again, acknowledgeLostImages: true })).storeSha256 }
  expect((await inspectRuntimeFirmwareSlots(last)).knownGood).toEqual({ ...rollback.knownGood!, integrity: 'unavailable' })
  await expect(rollbackRuntimeFirmwareSlot({ ...last, ...use })).rejects.toThrow('known-good integrity')
}, 60000)

test('a killed process leaves either the full store usable or the move complete', async () => {
  for (const cut of ['replacement-created', 'predecessor-closed'] as const) {
    const item = await setup(), input = join(item.root, 'worker.json')
    await writeFile(input, JSON.stringify({ cut, move: item.move }))
    const child = Bun.spawn([process.execPath, '--no-env-file', resolve(import.meta.dir, '../fixtures/updates/replace-worker.ts'), input], { stdout: 'ignore', stderr: 'pipe', timeout: 20000, killSignal: 'SIGTERM' })
    const stderr = await new Response(child.stderr).text(); await child.exited
    expect({ signal: child.signalCode, stderr }).toEqual({ signal: 'SIGKILL', stderr: '' })
    const old = await inspectRuntimeTrustStore(item.reference)
    if (cut === 'replacement-created') {
      expect(old).toEqual(item.before)
      expect((await moveRuntimeTrustStore({ ...item.move, output: join(item.root, 'retry') })).metadata).toEqual(item.before.metadata)
    }
    else expect(await inspectRuntimeTrustStore(moved(item, old.successor!.storeSha256))).toMatchObject({ storeId: old.successor!.storeId, metadata: item.before.metadata })
  }
}, 60000)

test('the native command needs its acknowledgement and prints the new pinned store', async () => {
  const item = await setup(), flags = ['updates:move', item.reference.directory, '--enrollment', item.trust.enrollmentDirectory, '--enrollment-sha256', item.trust.enrollmentSha256, '--store-sha256', item.reference.storeSha256, '--output', item.output]
  const refused = await command(flags).withTimeout(20000)
  expect([refused.exitCode, refused.stdout]).toEqual([1, ''])
  const result = await command([...flags, '--acknowledge-closed-store']).withTimeout(20000)
  expect(result.exitCode).toBe(0)
  expect(JSON.parse(result.stdout)).toMatchObject({ metadata: item.before.metadata, predecessor: { storeId: item.before.storeId }, physicalDeploymentAllowed: false })
}, 60000)
