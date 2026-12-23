import { afterEach, expect, test } from 'bun:test'
import { cp, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { enrollRuntimeTrust } from '../../resources/functions/drone/updates/enrollment'
import type { RuntimeUpdateProgress } from '../../resources/functions/drone/updates/store'
import { createRuntimeTrustStore, inspectRuntimeTrustStore, recoverRuntimeTrustStore, refreshRuntimeTrustStore } from '../../resources/functions/drone/updates/store'
import { platform, repository, target } from '../fixtures/updates/repository'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
/** Every refusal must come from the check under test, not from an unrelated failure. */
async function refused(attempt: Promise<unknown>, message: string) {
  const error = await attempt.then(() => { throw new Error('The attack was accepted') }, (cause: Error) => cause)
  const causes: string[] = []
  for (let at: unknown = error; at instanceof Error; at = at.cause) causes.push(at.message)
  expect(causes).toContain(message)
}
const image = Buffer.from('synthetic attack image, never execute or flash\n')

async function setup(options: Parameters<typeof repository>[1] = {}) {
  const root = await mkdtemp(join(tmpdir(), 'drone-update-attack-')); roots.push(root)
  const source = join(root, 'repository'), fixture = await repository(source, options)
  const enrollmentDirectory = join(root, 'enrollment')
  const { enrollmentSha256 } = enrollRuntimeTrust({ target, platform, trustedRootSha256: fixture.rootSha256, minimumReleaseSequence: 7, trustedRoot: fixture.rootPath, output: enrollmentDirectory })
  const directory = join(root, 'store')
  const { storeSha256 } = await createRuntimeTrustStore({ enrollmentDirectory, enrollmentSha256, output: directory })
  const reference = { enrollmentDirectory, enrollmentSha256, directory, storeSha256 }
  const refresh = (at = '2030-01-01T00:00:00Z', onProgress?: (event: Readonly<RuntimeUpdateProgress>) => void) =>
    refreshRuntimeTrustStore({ ...reference, repository: source, clock: { source: 'test-clock', read: () => new Date(at) }, onProgress })
  const inspect = () => inspectRuntimeTrustStore(reference)
  const versions = async () => Object.fromEntries((await inspect()).metadata.map(row => [row.role, row.version]))
  return { root, source, directory, reference, metadata: join(source, 'metadata'), fixture, refresh, inspect, versions }
}

test('consecutive root rotations are followed one at a time to the newest root', async () => {
  const item = await setup()
  await item.fixture.publish({ image, version: 2, rotateTargets: true })
  await item.fixture.publish({ image, version: 3, rotateTargets: true })
  expect((await item.refresh()).attempt?.phase).toBe('verified')
  expect(await item.versions()).toEqual({ root: 3, snapshot: 3, targets: 3, timestamp: 3 })
})

test('a missing intermediate root cannot be skipped to reach a newer key', async () => {
  const item = await setup()
  await item.fixture.publish({ image, version: 2, rotateTargets: true })
  await item.fixture.publish({ image, version: 3, rotateTargets: true })
  await unlink(join(item.metadata, '2.root.json'))
  await refused(item.refresh(), 'Failed to verify metadata targets')
  const stopped = await item.inspect()
  expect(stopped.attempt?.phase).toBe('maintenance')
  expect(stopped.metadata.find(row => row.role === 'root')!.version).toBe(1)
  expect(stopped.metadata.some(row => row.role === 'targets')).toBe(false)
})

test('replaying an entire older signed repository cannot lower any accepted version', async () => {
  const item = await setup(), old = join(item.root, 'old')
  await cp(item.metadata, old, { recursive: true })
  await item.fixture.publish({ image, version: 2, custom: { releaseSequence: 9 } })
  await item.refresh()
  const before = await item.versions()
  await rm(item.metadata, { recursive: true }); await cp(old, item.metadata, { recursive: true })
  await refused(item.refresh(), 'New timestamp version 1 is less than current version 2')
  expect(await item.versions()).toEqual(before)
  expect(await item.inspect()).toMatchObject({ releaseFloor: 9, attempt: { phase: 'maintenance' } })
})

test('a target signed by a revoked key is rejected after the rotation is accepted', async () => {
  const item = await setup()
  await item.fixture.publish({ image, version: 2, rotateTargets: true })
  await item.refresh()
  await item.fixture.publish({ image, version: 3, revokedTargetsSigner: true })
  await refused(item.refresh(), 'Failed to verify metadata targets')
  expect(await item.versions()).toMatchObject({ root: 2, targets: 2 })
})

test('a frozen repository stops authorizing updates once its metadata expires', async () => {
  const item = await setup()
  await item.refresh()
  const before = await item.versions()
  await refused(item.refresh('2036-01-01T00:00:00Z'), 'Final root.json is expired')
  expect(await item.versions()).toEqual(before)
  expect((await item.inspect()).attempt?.phase).toBe('maintenance')
})

test('a correctly signed image for another platform never raises the release floor', async () => {
  const item = await setup({ custom: { platform: 'another-board-v1', releaseSequence: 50 } })
  await refused(item.refresh(), 'Signed runtime platform or protocol does not match policy')
  expect((await item.inspect()).releaseFloor).toBe(7)
})

test('stopping between the last metadata commit and the release floor cannot reopen an older release', async () => {
  const item = await setup({ custom: { releaseSequence: 9 } })
  await refused(item.refresh(undefined, ({ phase, ordinal }) => {
    if (phase === 'metadata-committed' && ordinal === 2) throw new Error('Stopped before the release floor')
  }), 'Stopped before the release floor')
  // All metadata is accepted, but the release it authenticates is not credited yet.
  expect(await item.inspect()).toMatchObject({ generation: 3, releaseFloor: 7, attempt: { phase: 'maintenance' } })
  await item.fixture.publish({ image, version: 2, custom: { releaseSequence: 8 } })
  await refused(item.refresh(), 'An unresolved update attempt requires recovery')
  expect((await recoverRuntimeTrustStore(item.reference)).releaseFloor).toBe(9)
  await refused(item.refresh(), 'Signed release is below the trusted minimum release sequence')
  expect((await item.inspect()).releaseFloor).toBe(9)
})

for (const file of ['writer.sqlite', 'store.json']) test(`a damaged or substituted ${file} blocks the store and is never rebuilt`, async () => {
  const item = await setup(), other = await setup(), path = join(item.directory, file), original = await readFile(path)
  await item.refresh()
  const accepted = await item.inspect()
  for (const bytes of [Buffer.from('damaged'), await readFile(join(other.directory, file))]) {
    await writeFile(path, bytes)
    await expect(item.inspect()).rejects.toThrow()
    await expect(item.refresh()).rejects.toThrow()
    expect(await readFile(path)).toEqual(bytes)
  }
  await writeFile(path, original)
  expect(await item.inspect()).toEqual(accepted)
})
