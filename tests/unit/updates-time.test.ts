import { afterEach, expect, setSystemTime, test } from 'bun:test'
import { command } from '@stacksjs/testing'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildRuntime } from '../../resources/functions/drone/runtime/build'
import { enrollRuntimeTrust } from '../../resources/functions/drone/updates/enrollment'
import { createRuntimeTrustStore, inspectRuntimeTrustStore, moveRuntimeTrustStore, refreshRuntimeTrustStore, replaceRuntimeTrustStore, reserveRuntimeFirmwareCandidate, rollbackRuntimeFirmwareSlot, trialRuntimeFirmwareCandidate } from '../../resources/functions/drone/updates/store'
import { acquireRuntimeTime, directoryTimeExchange, signRuntimeTime, signRuntimeTimeFile, verifyRuntimeTime } from '../../resources/functions/drone/updates/time'
import { createHostSourceProject } from '../fixtures/updates/host-project'
import { platform, repository, target } from '../fixtures/updates/repository'

const roots: string[] = []
afterEach(async () => { setSystemTime(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
async function temporary() { const root = await mkdtemp(join(tmpdir(), 'drone-update-time-')); roots.push(root); return root }

/** An independent machine: its own key and its own clock. */
function machine(at = '2030-06-01T00:00:00Z', uncertaintyMs = 20) {
  const pair = generateKeyPairSync('ed25519'), state = { at, requests: 0 }
  return {
    state,
    publicKey: pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex'),
    privateKey: pair.privateKey.export({ format: 'pem', type: 'pkcs8' }),
    pair,
    exchange: async (request: Uint8Array) => { state.requests++; return Buffer.from(signRuntimeTime({ request, privateKey: pair.privateKey.export({ format: 'pem', type: 'pkcs8' }), uncertaintyMs, now: () => Date.parse(state.at) })) },
  }
}
async function setup(timeAuthority?: string) {
  const root = await temporary(), source = join(root, 'repository'), signed = await repository(source, { custom: { releaseSequence: 9 } }), enrollmentDirectory = join(root, 'enrollment'), directory = join(root, 'store')
  const { enrollmentSha256 } = enrollRuntimeTrust({ target, platform, trustedRootSha256: signed.rootSha256, minimumReleaseSequence: 1, trustedRoot: signed.rootPath, output: enrollmentDirectory })
  const trust = { enrollmentDirectory, enrollmentSha256 }, { storeSha256 } = await createRuntimeTrustStore({ ...trust, output: directory, timeAuthority })
  return { root, source, signed, trust, reference: { ...trust, directory, storeSha256 } }
}

test('a store with a time authority verifies metadata only at freshly signed time', async () => {
  const authority = machine(), item = await setup(authority.publicKey), refresh = { ...item.reference, repository: item.source }
  expect((await inspectRuntimeTrustStore(item.reference)).timeAuthority).toBe(authority.publicKey)
  await expect(refreshRuntimeTrustStore({ ...refresh, clock: { source: 'operator', read: () => new Date('2030-06-01T00:00:00Z') } })).rejects.toThrow('signed by its pinned authority')
  await expect(refreshRuntimeTrustStore({ ...refresh, clock: machine() })).rejects.toThrow('not from the pinned authority')
  expect((await inspectRuntimeTrustStore(item.reference)).attempt).toBeNull()
  const status = await refreshRuntimeTrustStore({ ...refresh, clock: authority })
  expect(status.attempt!.clockSource).toMatch(/^signed-time:[a-f0-9]{64}$/)
  // The latest possible time counts: signed time, its uncertainty and the time the exchange took.
  expect(status.clockFloorMs).toBeGreaterThanOrEqual(Date.parse('2030-06-01T00:00:00.020Z'))
  expect(status.clockFloorMs).toBeLessThan(Date.parse('2030-06-01T00:00:05Z'))
  authority.state.at = '2035-01-01T00:00:00Z'
  await expect(refreshRuntimeTrustStore({ ...refresh, clock: authority })).rejects.toThrow()
  expect((await inspectRuntimeTrustStore(item.reference)).attempt!.phase).toBe('maintenance')
})

test('a store without a time authority refuses signed time it cannot check', async () => {
  const item = await setup()
  await expect(refreshRuntimeTrustStore({ ...item.reference, repository: item.source, clock: machine() })).rejects.toThrow('independently trusted update clock')
  await expect(createRuntimeTrustStore({ ...item.trust, output: join(item.root, 'bad'), timeAuthority: 'AB'.repeat(32) })).rejects.toThrow('Ed25519 public key')
  expect(await readdir(item.root)).not.toContain('bad')
})

test('replayed, altered, foreign and mislabelled statements are refused', async () => {
  const authority = machine(), storeId = 'a'.repeat(32), options = { authority: authority.publicKey, storeId }
  let recorded: Uint8Array | undefined
  const time = await acquireRuntimeTime({ ...options, exchange: async request => recorded = await authority.exchange(request) })
  expect(verifyRuntimeTime({ ...options, request: time.request, statement: time.statement })).toEqual({ timeMs: Date.parse('2030-06-01T00:00:00Z'), uncertaintyMs: 20 })
  await expect(acquireRuntimeTime({ ...options, exchange: async () => recorded! })).rejects.toThrow('answers another request')
  expect(() => verifyRuntimeTime({ ...options, storeId: 'b'.repeat(32), request: time.request, statement: time.statement })).toThrow('another update store')
  const altered = (change: Record<string, unknown>) => ({ ...options, request: time.request, statement: JSON.stringify({ ...JSON.parse(time.statement), ...change }) })
  for (const [change, reason] of [[{ timeMs: 1 }, 'signature'], [{ uncertaintyMs: 0 }, 'signature'], [{ uncertaintyMs: 60_001 }, 'Invalid'], [{ timeMs: 1.5 }, 'Invalid'], [{ extra: 1 }, 'Unsupported'], [{ schema: 'other' }, 'Unsupported']] as const) expect(() => verifyRuntimeTime(altered(change))).toThrow(reason)
  // The same key signing the same values for another purpose is not a statement of time.
  const { requestSha256, timeMs, uncertaintyMs } = JSON.parse(time.statement)
  expect(() => verifyRuntimeTime(altered({ signature: sign(null, Buffer.from(`${requestSha256}\n${timeMs}\n${uncertaintyMs}\n`), authority.pair.privateKey).toString('hex') }))).toThrow('signature')
  await expect(acquireRuntimeTime({ ...options, exchange: async () => new Uint8Array(4097) })).rejects.toThrow('size')
  expect(() => signRuntimeTime({ request: Buffer.from('{}'), privateKey: authority.privateKey, uncertaintyMs: 0 })).toThrow('Unsupported')
  expect(() => signRuntimeTime({ request: Buffer.from(time.request), privateKey: authority.privateKey, uncertaintyMs: 60_001 })).toThrow('uncertainty')
})

test('a changed or slept host clock ends the exchange instead of hiding its age', async () => {
  const authority = machine(), options = { authority: authority.publicKey, storeId: 'a'.repeat(32) }
  await expect(acquireRuntimeTime({ ...options, async exchange(request) { const answer = await authority.exchange(request); setSystemTime(new Date(Date.now() + 3_600_000)); return answer } })).rejects.toThrow('slept or its clock was changed')
  setSystemTime()
  const time = await acquireRuntimeTime({ ...options, exchange: authority.exchange }), first = time.read().getTime()
  await Bun.sleep(30)
  expect(time.read().getTime() - first).toBeGreaterThanOrEqual(25)
  setSystemTime(new Date(Date.now() - 3_600_000))
  expect(() => time.read()).toThrow('slept or its clock was changed')
})

test('a clock floor that is ahead is repaired only by moving, with signed proof', async () => {
  const item = await setup(), authority = machine(), wrong = '2033-01-01T00:00:00Z', output = join(item.root, 'moved')
  const before = await refreshRuntimeTrustStore({ ...item.reference, repository: item.source, clock: { source: 'wrong-clock', read: () => new Date(wrong) } })
  await expect(refreshRuntimeTrustStore({ ...item.reference, repository: item.source, clock: { source: 'right-clock', read: () => new Date('2030-06-01T00:00:00Z') } })).rejects.toThrow('reversed update clock')
  const move = { ...item.reference, output, acknowledgeClosedStore: true as const }
  await expect(moveRuntimeTrustStore({ ...move, repairClock: authority })).rejects.toThrow('needs a time authority')
  await expect(moveRuntimeTrustStore({ ...move, timeAuthority: authority.publicKey, repairClock: machine() })).rejects.toThrow('not from the pinned authority')
  for (const at of [wrong, '2032-12-31T23:59:59.990Z', '2034-01-01T00:00:00Z']) {
    authority.state.at = at
    await expect(moveRuntimeTrustStore({ ...move, timeAuthority: authority.publicKey, repairClock: authority })).rejects.toThrow('not ahead')
  }
  expect(await inspectRuntimeTrustStore(item.reference)).toEqual(before)
  authority.state.at = '2030-06-01T00:00:00Z'
  const repaired = await moveRuntimeTrustStore({ ...move, timeAuthority: authority.publicKey, repairClock: authority }), next = { ...item.trust, directory: output, storeSha256: repaired.storeSha256 }
  const floorMs = Date.parse('2030-05-31T23:59:59.980Z')
  expect(repaired).toMatchObject({ releaseFloor: 9, metadata: before.metadata, clockFloorMs: floorMs, timeAuthority: authority.publicKey, predecessor: { clockFloorMs: Date.parse(wrong) }, clockRepair: { replacedFloorMs: Date.parse(wrong), floorMs, timeMs: Date.parse(authority.state.at), uncertaintyMs: 20 } })
  expect(await refreshRuntimeTrustStore({ ...next, repository: item.source, clock: authority })).toMatchObject({ attempt: { phase: 'verified' }, clockRepair: repaired.clockRepair })
  // A plain move keeps the authority and the repaired floor, and no longer needs the old proof.
  const last = await moveRuntimeTrustStore({ ...next, output: join(item.root, 'last'), acknowledgeClosedStore: true })
  expect(last).toMatchObject({ timeAuthority: authority.publicKey, clockRepair: null })
  expect(last.clockFloorMs).toBeGreaterThan(floorMs)
  expect((await inspectRuntimeTrustStore(item.reference)).clockFloorMs).toBe(Date.parse(wrong))
})

test('a replacement keeps the time authority unless a new one is given', async () => {
  for (const change of [false, true]) {
    const authority = machine(), item = await setup(authority.publicKey), other = machine(), source = join(item.root, 'new-repository'), signed = await repository(source), enrollmentDirectory = join(item.root, 'new-enrollment')
    const { enrollmentSha256 } = enrollRuntimeTrust({ target, platform, trustedRootSha256: signed.rootSha256, minimumReleaseSequence: 1, trustedRoot: signed.rootPath, output: enrollmentDirectory }), replacement = { enrollmentDirectory, enrollmentSha256 }, output = join(item.root, 'replacement')
    const created = await replaceRuntimeTrustStore({ ...item.reference, replacement, output, acknowledgeReplacedTrust: true, ...change ? { timeAuthority: other.publicKey } : {} }), used = change ? other : authority
    expect(created).toMatchObject({ timeAuthority: used.publicKey, carried: null, predecessor: { storeId: expect.any(String) as string } })
    expect((await refreshRuntimeTrustStore({ ...replacement, directory: output, storeSha256: created.storeSha256, repository: source, clock: used })).attempt!.phase).toBe('verified')
  }
})

test('one signed statement covers a host trial, and a repaired store keeps its known-good image', async () => {
  const root = await temporary(), authority = machine('2033-01-01T00:00:00Z'), { project, sourceRevision } = await createHostSourceProject(root), build = await buildRuntime({ project }), image = new Uint8Array(await Bun.file(build.artifact).arrayBuffer())
  const source = join(root, 'repository'), signed = await repository(source, { image, custom: { platform: 'host-neutral-bench-v1', sourceRevision } }), enrollmentDirectory = join(root, 'enrollment'), directory = join(root, 'store')
  const { enrollmentSha256 } = enrollRuntimeTrust({ target, platform: 'host-neutral-bench-v1', trustedRootSha256: signed.rootSha256, minimumReleaseSequence: 7, trustedRoot: signed.rootPath, output: enrollmentDirectory })
  const trust = { enrollmentDirectory, enrollmentSha256 }, { storeSha256 } = await createRuntimeTrustStore({ ...trust, output: directory, timeAuthority: authority.publicKey }), reference = { ...trust, directory, storeSha256 }, use = { repository: source, clock: authority, project }
  const candidate = (await reserveRuntimeFirmwareCandidate({ ...reference, ...use })).candidate!
  await Bun.sleep(200)
  const requests = authority.state.requests
  authority.state.at = '2033-01-01T00:01:00Z'
  const good = await trialRuntimeFirmwareCandidate({ ...reference, ...use, candidateId: candidate.id })
  expect(authority.state.requests).toBe(requests + 1)
  expect(good.knownGood!.confirmedClockMs!).toBeGreaterThan(good.store.attempt!.startedMs)
  authority.state.at = '2030-06-01T00:00:00Z'
  const output = join(root, 'moved'), moved = await moveRuntimeTrustStore({ ...reference, output, acknowledgeClosedStore: true, repairClock: authority })
  const rollback = await rollbackRuntimeFirmwareSlot({ ...trust, directory: output, storeSha256: moved.storeSha256, ...use })
  expect(rollback).toMatchObject({ knownGood: { candidateId: candidate.id, phase: 'confirmed' }, retainedSlots: 2 })
  expect(rollback.store.clockFloorMs).toBeLessThan(Date.parse('2030-06-01T01:00:00Z'))
}, 60000)

test('the file exchange waits for a complete statement and cleans up its request', async () => {
  const root = await temporary(), authority = machine(), key = join(root, 'authority.pem'), box = join(root, 'exchange'), options = { authority: authority.publicKey, storeId: 'a'.repeat(32) }
  await writeFile(key, authority.privateKey, { mode: 0o600 }); await mkdir(box, { mode: 0o700 })
  let statement = ''
  const exchange = directoryTimeExchange(box, { onRequest(paths) { statement = paths.statement; setTimeout(() => signRuntimeTimeFile({ request: paths.request, key, uncertaintyMs: 5, output: paths.statement }), 250) } })
  const time = await acquireRuntimeTime({ ...options, ...exchange })
  expect(Math.abs(time.read().getTime() - Date.now())).toBeLessThan(5000)
  expect(await readdir(box)).toEqual([])
  await writeFile(statement, '{}', { mode: 0o600 })
  expect(() => signRuntimeTimeFile({ request: key, key, uncertaintyMs: 5, output: statement })).toThrow('already exists')
  await expect(acquireRuntimeTime({ ...options, ...directoryTimeExchange(box, { timeoutMs: 150 }) })).rejects.toThrow('arrived in time')
  expect(await readdir(box)).toEqual([statement.slice(box.length + 1)])
})

test('native commands create a key, sign a waiting request and repair a clock floor', async () => {
  const root = await temporary(), key = join(root, 'authority.pem'), box = join(root, 'exchange'), item = await setup()
  await mkdir(box, { mode: 0o700 })
  const made = await command(['updates:time-key', '--output', key]).withTimeout(20000), { publicKey } = JSON.parse(made.stdout) as { publicKey: string }
  expect((await stat(key)).mode & 0o777).toBe(0o600)
  expect(made.stdout).not.toContain('PRIVATE')
  await refreshRuntimeTrustStore({ ...item.reference, repository: item.source, clock: { source: 'wrong-clock', read: () => new Date('2033-01-01T00:00:00Z') } })
  const flags = ['--enrollment', item.trust.enrollmentDirectory, '--enrollment-sha256', item.trust.enrollmentSha256], output = join(root, 'moved')
  const signing = async () => {
    for (let wait = 0; wait < 200; wait++) {
      const name = (await readdir(box)).find(entry => entry.endsWith('.request.json') && !entry.startsWith('.'))
      if (name) return command(['updates:time-sign', join(box, name), '--key', key, '--uncertainty-ms', '50', '--output', join(box, name.replace('request', 'statement'))]).withTimeout(20000)
      await Bun.sleep(50)
    }
    throw new Error('No request appeared')
  }
  const move = ['updates:move', item.reference.directory, ...flags, '--store-sha256', item.reference.storeSha256, '--output', output, '--acknowledge-closed-store', '--time-authority', publicKey]
  const incomplete = await command([...move, '--repair-clock-floor']).withTimeout(20000)
  expect([incomplete.exitCode, incomplete.stdout]).toEqual([1, ''])
  const [moved, answered] = await Promise.all([command([...move, '--repair-clock-floor', '--time-exchange', box]).withTimeout(40000), signing()])
  expect([moved.exitCode, answered.exitCode]).toEqual([0, 0])
  const status = JSON.parse(moved.stdout) as { storeSha256: string, clockFloorMs: number, timeAuthority: string }
  expect(status.timeAuthority).toBe(publicKey)
  expect(Math.abs(status.clockFloorMs - Date.now())).toBeLessThan(60000)
  const refresh = ['updates:refresh', output, ...flags, '--store-sha256', status.storeSha256, '--repository', item.source]
  expect((await command([...refresh, '--trusted-system-clock-source', 'operator']).withTimeout(20000)).exitCode).toBe(1)
  const [refreshed, second] = await Promise.all([command([...refresh, '--time-exchange', box]).withTimeout(40000), signing()])
  expect([refreshed.exitCode, second.exitCode]).toEqual([0, 0])
  expect(JSON.parse(refreshed.stdout)).toMatchObject({ attempt: { phase: 'verified' } })
  expect(await readFile(join(output, 'store.json'), 'utf8')).toContain('drone-runtime-store-v4')
}, 120000)
