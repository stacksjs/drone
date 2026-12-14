import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { groundPractice } from '../../resources/functions/drone/agriculture/ground-practice'
import { reviewGroundReturns } from '../../resources/functions/drone/agriculture/ground-returns'
import { exercises, groundExercises, reviewTrial } from '../../resources/functions/drone/agriculture/grower-trial'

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

test('ground and survey attempts cannot be substituted, mixed or reordered', () => {
  const survey = example()
  const steps = groundExercises.map(({ id }, index) => ({ ...survey.steps[index]!, task: id }))
  const record = { ...survey, profile: 'grower-ground-v1', steps }
  expect(reviewTrial(record)).toMatchObject({ profile: record.profile, completed: 5, fieldAcceptanceVerified: false })
  expect(reviewTrial({ ...record, steps: steps.slice(0, 2) })).toMatchObject({ complete: false, untouched: ['fence', 'herd', 'soil'] })
  for (const invalid of [{ ...survey, steps }, { ...record, steps: survey.steps }, { ...record, steps: steps.toReversed() },
    { ...record, profile: 'grower-ground-v2' }, { ...record, steps: [steps[0], survey.steps[1]] }])
    expect(() => reviewTrial(invalid)).toThrow()
})

test('ground practice exports only fixed participant material and rejects altered example text', async () => {
  const root = mkdtempSync(join(tmpdir(), 'trial-files-'))
  try {
    const path = join(root, 'kit'), examples = join(root, 'examples')
    for (const dir of ['harvest', 'herd', 'registration', 'roots', 'fence', 'pests'])
      cpSync(join('examples', dir), join(examples, dir), { recursive: true })
    const result = await groundPractice(examples, path)
    expect(result.files).toBe(14)
    const manifest = readFileSync(join(path, 'manifest.json'), 'utf8')
    expect(manifest).not.toMatch(/survey\.csv|report\.json|answers|inspection|thermal/)
    expect(readFileSync(join(path, 'probe-card.txt'), 'utf8')).toContain('depth-450')
    await expect(groundPractice(examples, path)).rejects.toThrow()
    writeFileSync(join(examples, 'harvest/plan.csv'), 'unreviewed material')
    const rejected = join(root, 'rejected')
    await expect(groundPractice(examples, rejected)).rejects.toThrow('Unknown ground practice material')
    expect(existsSync(rejected)).toBe(false)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('observer completion never fills gaps or conceals incorrect sample context, stale sheets or private fields', async () => {
  const root = mkdtempSync(join(tmpdir(), 'private-trial-'))
  try {
    const kit = join(root, 'kit')
    await groundPractice('examples', kit)
    const survey = example()
    const steps = groundExercises.map(({ id }, index) => ({ ...survey.steps[index]!, task: id }))
    const trial = reviewTrial({ ...survey, profile: 'grower-ground-v1', steps })
    const review = () => reviewGroundReturns(trial, kit, root)
    await expect(reviewGroundReturns(reviewTrial(survey), kit, root)).rejects.toThrow()
    expect((await review()).results.map(row => row.status)).toEqual(Array(5).fill('missing'))
    const pests = readFileSync(join(kit, 'pests/checks.csv'), 'utf8')
      .replace('checks-v1', 'pest-checks-v2').replace('sample,reference', 'sample,reference,weeds,damage')
      .replaceAll(',unchecked', ',unchecked,unchecked,unchecked')
      .replace('cell-0,unchecked,unchecked,unchecked', 'cell-0,present,present,present')
      .replace('cell-26,unchecked,unchecked,unchecked', 'cell-26,absent,absent,present')
      .replace('cell-7,unchecked', 'cell-7,absent')
    const fence = readFileSync(join(kit, 'fence/checks.csv'), 'utf8')
    writeFileSync(join(root, 'pests.csv'), pests)
    writeFileSync(join(root, 'fence.csv'), fence.replace(/[0-9a-f]{64}/, '0'.repeat(64)))
    writeFileSync(join(root, 'herd-marks.json'), '{"name":"private-name"}')
    const result = await review()
    expect(result.allFilesMatch).toBe(false)
    expect(result.results[0]).toMatchObject({ observer: 'completed', status: 'different', differences: ['cell-0', 'cell-7'] })
    expect(result.results.map(row => row.status)).toEqual(['different', 'invalid', 'invalid', 'missing', 'missing'])
    expect(JSON.stringify(result)).not.toContain('private-name')
    writeFileSync(join(root, 'pests.csv'), pests.replace('cell-7,', 'cell-999,'))
    expect((await review()).results[0]?.status).toBe('invalid')
    writeFileSync(join(kit, 'fence/checks.csv'), fence + '\n')
    await expect(review()).rejects.toThrow('Wrong practice input')
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})
