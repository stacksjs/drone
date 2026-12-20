import { expect, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { command } from '@stacksjs/testing'
import { checkTuningCandidate, createTuningRecord, manualTuningGuard, proposeTuningStep, verifyTuningRecord } from '../../resources/functions/drone/controls/tuning'

test('the recorded tuning clears every gate, and each gate refuses something', () => {
  const recorded = checkTuningCandidate([1, 1, 1], 'roll')
  expect(recorded.accepted).toBe(true)
  expect(recorded.margins.map(m => m.sensorDelayMs)).toEqual(manualTuningGuard.margins.map(m => m.sensorDelayMs))
  expect(recorded.step!.finalPositionErrorM).toBeLessThan(manualTuningGuard.step.maxFinalErrorM)
  // The linear margin model refuses a high roll gain on gain margin with added delay, and a low yaw gain on phase.
  expect(checkTuningCandidate([2.5, 1, 1], 'roll').reasons).toEqual(['tuning-gain-margin-at-40ms'])
  expect(checkTuningCandidate([1, 1, 0.67], 'yaw').reasons).toContain('tuning-phase-margin-at-0ms')
  // A low roll gain passes the margins but not the simulated step: it tilts past the bound and never settles.
  const soft = checkTuningCandidate([0.5, 1, 1], 'roll')
  expect(soft.reasons).toEqual(['tuning-step-final-error', 'tuning-step-tilt', 'tuning-step-unsettled'])
  expect(soft.margins.every(m => m.stable)).toBe(true)
}, 120000)

test('accepted steps chain, refused steps leave the record alone, and tampering is found', async () => {
  const empty = await createTuningRecord()
  expect(await verifyTuningRecord(empty)).toEqual([1, 1, 1])
  const first = await proposeTuningStep(empty, { axis: 'roll', to: 1.5, reason: 'Sharper roll after the identification run', operator: 'bench' })
  expect(first.accepted).toBe(true)
  expect(empty.entries).toHaveLength(0)
  const second = await proposeTuningStep(first.record, { axis: 'pitch', to: 1.5, reason: 'Match roll', operator: 'bench' })
  expect(second.accepted).toBe(true)
  expect(await verifyTuningRecord(second.record)).toEqual([1.5, 1.5, 1])
  expect(second.record.entries[1]!.previousHash).toBe(second.record.entries[0]!.hash)
  // Bounds and step size are refused before any check runs.
  for (const [to, reason] of [[2.6, 'tuning-scale-out-of-range'], [2.4, 'tuning-step-too-large'], [1.5, 'tuning-no-change']] as const) {
    const refused = await proposeTuningStep(second.record, { axis: 'roll', to, reason: 'probe', operator: 'bench' })
    expect({ accepted: refused.accepted, reasons: refused.check.reasons }).toEqual({ accepted: false, reasons: [reason] })
    expect(refused.record).toBe(second.record)
  }
  await expect(proposeTuningStep(second.record, { axis: 'roll', to: 1.2, reason: ' ', operator: 'bench' })).rejects.toThrow()
  // Editing a recorded value, reason or check, or dropping an entry, breaks the replay.
  const edited = structuredClone(second.record)
  edited.entries[0]!.to = 2
  await expect(verifyTuningRecord(edited)).rejects.toThrow()
  const reworded = structuredClone(second.record)
  reworded.entries[1]!.reason = 'Different'
  await expect(verifyTuningRecord(reworded)).rejects.toThrow('hash mismatch')
  const dropped = structuredClone(second.record)
  dropped.entries.shift()
  await expect(verifyTuningRecord(dropped)).rejects.toThrow()
  const forged = structuredClone(second.record)
  forged.entries[1]!.check.accepted = false
  await expect(verifyTuningRecord(forged)).rejects.toThrow()
}, 120000)

test('native tune command appends to a record file and refuses without changing it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'drone-tuning-'))
  try {
    const path = join(directory, 'tuning.json')
    const missing = await command(['controls:tune', path, '--axis', 'roll', '--to', '1.2', '--reason', 'probe', '--operator', 'bench']).withTimeout(60000)
    expect(missing.exitCode).toBe(1)
    const created = await command(['controls:tune', path, '--init', '--axis', 'roll', '--to', '1.2', '--reason', 'probe', '--operator', 'bench']).withTimeout(60000)
    expect(JSON.parse(created.stdout)).toMatchObject({ accepted: true, scales: [1.2, 1, 1] })
    const before = await readFile(path, 'utf8')
    const refused = await command(['controls:tune', path, '--axis', 'yaw', '--to', '0.67', '--reason', 'probe', '--operator', 'bench']).withTimeout(60000)
    expect(refused.exitCode).toBe(1)
    expect(JSON.parse(refused.stdout).accepted).toBe(false)
    expect(await readFile(path, 'utf8')).toBe(before)
    const verified = await command(['controls:tune', path, '--verify']).withTimeout(60000)
    expect(JSON.parse(verified.stdout)).toEqual({ scales: [1.2, 1, 1], entries: 1 })
  }
  finally { await rm(directory, { recursive: true, force: true }) }
}, 180000)
