import { afterAll, expect, test } from 'bun:test'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { command } from '@stacksjs/testing'
import type { CargoFleetCheckpoint } from '../../resources/functions/drone/cargo/fleet-checkpoint'
import { createCargoFleetSession, simulateCargoFleet } from '../../resources/functions/drone/cargo/fleet'
import { restoreCargoFleet, saveCargoFleet } from '../../resources/functions/drone/cargo/fleet-checkpoint'

type World = ReturnType<typeof createCargoFleetSession>
const directory = await mkdtemp(join(tmpdir(), 'cargo-fleet-checkpoint-'))
afterAll(() => rm(directory, { recursive: true, force: true }))
function advance(world: World, until: (state: ReturnType<World['snapshot']>) => boolean) {
  for (let nowMs = (world.snapshot().atMs ?? -4) + 4; ; nowMs += 4) if (world.step(nowMs).terminal || until(world.snapshot())) return
}
function finish(world: World) { try { advance(world, () => false); return world.result() } finally { world.close() } }
function decide(world: World, action: 'cancel' | 'resume', sequence: number) {
  const state = world.snapshot()
  return world.decide({ version: 1, evidence: 'modeled-cargo-transport-decision-v1', contextId: state.operator.contextId, bootId: 102n, sessionId: 202n, reference: state.receiver!.reference, sourceEventId: state.stationSourceEventId!, sequence, issuedAtMs: state.atMs!, action })
}

test('a run stopped at any phase and opened again ends exactly like one that never stopped', () => {
  const whole = simulateCargoFleet({ scenario: 'source-blocks-delivery-route' })
  const phases: ((state: ReturnType<World['snapshot']>) => boolean)[] = [
    state => state.atMs === 0,
    state => state.station?.phase === 'falling',
    state => state.station?.phase === 'moving',
    state => state.receiver?.mission.taskId === 'detour-start',
    state => state.receiver?.mission.taskId === 'detour-back-1',
  ]
  for (const phase of phases) {
    const world = createCargoFleetSession({ scenario: 'source-blocks-delivery-route' })
    world.step(0)
    if (!phase(world.snapshot())) advance(world, phase)
    const text = saveCargoFleet(world), before = world.snapshot()
    world.close()
    const restored = restoreCargoFleet(text)
    expect(restored.snapshot()).toEqual(before)
    // Saving again changes nothing, so a restored run can be stopped as often as needed.
    expect(saveCargoFleet(restored)).toBe(text)
    expect(finish(restored)).toEqual(whole)
  }
}, 120000)

test('a run stopped while the receiver holds in the air, with both carriers changing plans, still ends the same', () => {
  const scenario = 'source-blocks-route-in-flight', whole = simulateCargoFleet({ scenario })
  const phases: ((state: ReturnType<World['snapshot']>) => boolean)[] = [
    state => state.receiver?.mission.taskId === 'site' && state.receiver.mission.state === 'paused',
    state => state.receiver?.mission.taskId === 'detour-out-2',
  ]
  for (const phase of phases) {
    const world = createCargoFleetSession({ scenario })
    world.step(0); advance(world, phase)
    expect(phase(world.snapshot())).toBe(true)
    const text = saveCargoFleet(world)
    world.close()
    expect(finish(restoreCargoFleet(text))).toEqual(whole)
  }
}, 120000)

test('operator decisions survive a stop, and a used one cannot be used again', () => {
  const world = createCargoFleetSession()
  advance(world, state => state.station?.phase === 'moving' && Math.hypot(...state.station.parcel!.velocityMps) > .1)
  expect(decide(world, 'cancel', 1).outcome).toBe('accepted')
  expect(decide(world, 'resume', 2)).toEqual({ outcome: 'refused', reason: 'station-not-stopped' })
  advance(world, state => state.station?.phase === 'cancelled')
  const restored = restoreCargoFleet(saveCargoFleet(world))
  expect(restored.snapshot()).toEqual(world.snapshot())
  expect(decide(restored, 'resume', 2)).toEqual({ outcome: 'refused', reason: 'operator-sequence' })
  for (const each of [world, restored]) expect(decide(each, 'resume', 3).outcome).toBe('accepted')
  const run = finish(restored)
  expect(run).toEqual(finish(world))
  expect(run.status).toBe('completed')
  expect(run.operator!.events).toHaveLength(3)
}, 60000)

test('a changed, malformed or finished run cannot be opened', () => {
  const world = createCargoFleetSession()
  expect(() => saveCargoFleet(world)).toThrow('no active state')
  advance(world, state => state.station?.phase === 'moving' && Math.hypot(...state.station.parcel!.velocityMps) > .1)
  decide(world, 'cancel', 1)
  const text = saveCargoFleet(world), saved = JSON.parse(text) as CargoFleetCheckpoint
  world.close()
  expect(() => saveCargoFleet(world)).toThrow('no active state')
  const mismatched: Partial<CargoFleetCheckpoint>[] = [{ scenario: 'source-holds-after-delivery' }, { atMs: saved.atMs + 4 }, { atMs: 180000 }, { decisions: [] }, { stateSha256: '0'.repeat(64) }, { contextId: crypto.randomUUID() }]
  for (const change of mismatched) expect(() => restoreCargoFleet(JSON.stringify({ ...saved, ...change }))).toThrow('cargo-fleet-checkpoint-mismatch')
  const malformed: unknown[] = [null, [], { ...saved, version: 2 }, { ...saved, extra: 1 }, { ...saved, scenario: 'other' }, { ...saved, atMs: 3 }, { ...saved, atMs: 1e9 }, { ...saved, contextId: 'x' }, { ...saved, stateSha256: 'x' },
    { ...saved, decisions: [{ ...saved.decisions[0], sequence: 2 }] }, { ...saved, decisions: [{ ...saved.decisions[0], atMs: saved.atMs + 4 }] }, { ...saved, decisions: [{ ...saved.decisions[0], action: 'arm' }] }]
  for (const value of malformed) expect(() => restoreCargoFleet(JSON.stringify(value))).toThrow('cargo-fleet-checkpoint-invalid')
  for (const broken of ['', '{', text.slice(0, -10), ' '.repeat(20000)]) expect(() => restoreCargoFleet(broken)).toThrow('cargo-fleet-checkpoint-invalid')
}, 120000)

test('the native commands save a private file, never overwrite it, and finish the run from it', async () => {
  const path = join(directory, 'saved.json'), save = ['cargo:fleet-checkpoint', '--scenario', 'source-holds-after-delivery', '--at-ms', '30000', '--output', path]
  const first = await command(save).withTimeout(30000)
  expect(first.exitCode).toBe(0)
  expect(JSON.parse(first.stdout)).toMatchObject({ atMs: 30000, parcel: 'receiver-body' })
  expect((await stat(path)).mode & 0o777).toBe(0o600)
  expect((await command(save).withTimeout(30000)).exitCode).toBe(1)
  const restored = await command(['cargo:fleet-restore', path]).withTimeout(30000)
  expect(restored.exitCode).toBe(0)
  expect(JSON.parse(restored.stdout)).toMatchObject({ status: 'completed', restoredAtMs: 30000, scenario: 'source-holds-after-delivery', physicalFlightEnabled: false })
  await Bun.write(join(directory, 'changed.json'), (await Bun.file(path).text()).replace('30000', '30004'))
  const changed = await command(['cargo:fleet-restore', join(directory, 'changed.json')]).withTimeout(30000)
  expect(changed.exitCode).toBe(1)
  expect(changed.stdout).toBe('')
}, 150000)
