import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exercises, reviewTrial } from '../../resources/functions/drone/agriculture/grower-trial'

function example() {
  return {
    profile: 'grower-walkthrough-v1', revision: 'c'.repeat(40), mode: 'rehearsal', consent: true, disposition: 'would-use',
    steps: exercises.map(({ id }, i) => ({
      task: id, durationMs: (i + 1) * 1000, result: 'completed', requests: 0, hints: 0, corrections: 0, confusion: 'none',
    })),
  }
}

test('attempted tasks, completion and independence remain distinct from the grower response', () => {
  const record = example()
  record.steps[0]!.result = 'incomplete'
  record.steps[1]!.hints = 1
  record.steps[2]!.requests = 1
  record.steps[3]!.corrections = 2
  expect(reviewTrial(record)).toMatchObject({
    complete: true, unassisted: 3, completed: 4, elapsedMs: 15000, mode: 'rehearsal', untouched: [],
    syntheticTasks: true, participantVerified: false, fieldAcceptanceVerified: false,
  })
  expect(reviewTrial({ ...record, mode: 'grower-observed' }).fieldAcceptanceVerified).toBe(false)
  expect(reviewTrial({ ...record, disposition: 'not-asked' }).complete).toBe(false)
  record.steps[1]!.result = 'interrupted'
  expect(reviewTrial(record).complete).toBe(false)
})

test('reject unexpected identifying fields, malformed declarations, invented counts and reordered records', () => {
  const record = example()
  for (const patch of [{ name: 'x' }, { consent: false }, { revision: 'main' }, { mode: 'field' }, { steps: [] },
    { steps: record.steps.toReversed() }, { steps: [...record.steps, record.steps[0]] }, { disposition: 'pass' }])
    expect(() => reviewTrial({ ...record, ...patch })).toThrow()
  for (const patch of [{ hints: -1 }, { requests: 1000 }, { corrections: 1.5 }, { durationMs: 0 }, { confusion: 'private notes' },
    { task: 'coverage' }, { result: 'skipped' }, { observer: 'x' }])
    expect(() => reviewTrial({ ...record, steps: [{ ...record.steps[0], ...patch }] })).toThrow()
})

test('early finish reports unattempted tasks and stays incomplete through Buddy', () => {
  const root = mkdtempSync(join(tmpdir(), 'trial-'))
  try {
    const record = example(), path = join(root, 'report.json')
    record.steps.splice(2)
    writeFileSync(path, JSON.stringify(record))
    const run = spawnSync('./buddy', ['farming:trial', path], { encoding: 'utf8' })
    expect(run.status).toBe(2)
    expect(JSON.parse(run.stdout)).toMatchObject({ untouched: ['photo', 'animal', 'water'], elapsedMs: 3000, complete: false })
    writeFileSync(path, JSON.stringify({ ...record, name: 'private-name' }))
    const bad = spawnSync('./buddy', ['farming:trial', path], { encoding: 'utf8' })
    expect(bad.status).toBe(1)
    expect(bad.stdout + bad.stderr).not.toContain('private-name')
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 15000)
