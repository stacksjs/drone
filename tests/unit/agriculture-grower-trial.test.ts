import { reviewTrialFolder } from '../../resources/functions/drone/agriculture/trial-folder'
import { checkFarmExit, farmCommandResult } from '../../scripts/farm-command-result'
import { summarizeTrials } from '../../resources/functions/drone/agriculture/trial-summary'
import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { groundPractice } from '../../resources/functions/drone/agriculture/ground-practice'
import { reviewGroundReturns } from '../../resources/functions/drone/agriculture/ground-returns'
import { exercises, groundExercises, irrigationExercises, irrigationProfile, reviewExercises, reviewTrial, waterExercises } from '../../resources/functions/drone/agriculture/grower-trial'
import { checkpointText, restoreCheckpoint } from '../../resources/functions/drone/agriculture/trial-client'

function runTrial(expected: 1 | 2, ...args: string[]) {
  const start = performance.now()
  const result = spawnSync('./buddy', ['farming:trial', ...args], { encoding: 'utf8' })
  const elapsed = performance.now() - start
  if (expected === 2) return farmCommandResult('buddy', 'farming:trial', expected, result, elapsed)
  checkFarmExit('buddy', 'farming:trial', expected, result, elapsed)
  expect(result.stdout.length).toBe(0)
  expect(result.stderr.length).toBeGreaterThan(0)
  return result
}

function example() {
  return {
    profile: 'grower-walkthrough-v1', revision: 'c'.repeat(40), mode: 'rehearsal', consent: true, disposition: 'would-use',
    steps: exercises.map(({ id }, i) => ({
      task: id, durationMs: (i + 1) * 1000, result: 'completed', requests: 0, hints: 0, corrections: 0, confusion: 'none',
    })),
  }
}

test('private checkpoints preserve ordered attempts and cannot serve as a finished report', async () => {
  const { steps, disposition, ...session } = example()
  steps[1]!.result = 'interrupted'
  steps[1]!.hints = 2
  const partial = steps.slice(0, 2)
  const file = (text: string) => new File([text], 'progress.json')
  const text = await checkpointText(session, partial)
  const saved = JSON.parse(text)
  expect(() => reviewTrial(saved)).toThrow()
  expect(text).not.toMatch(/check"|prompt|disposition|would-use/)
  const restored = await restoreCheckpoint(session, file(text))
  expect(restored).toEqual(partial)
  const report = reviewTrial({ ...session, disposition, steps: [...restored, ...steps.slice(2)] })
  expect(report.complete).toBe(false)
  expect(report.steps).toEqual(steps)
  for (const changed of [{ profile: 'grower-ground-v1' }, { mode: 'grower-observed' }, { revision: 'd'.repeat(40) }, { consent: false }])
    await expect(restoreCheckpoint({ ...session, ...changed }, file(text))).rejects.toThrow()
  for (const bad of [text.replace('interrupted', 'completed'), text.slice(0, -8), '', ' '.repeat(16385), JSON.stringify(example())])
    await expect(restoreCheckpoint(session, file(bad))).rejects.toThrow()
  for (const rows of [[], steps, partial.slice().reverse()])
    await expect(checkpointText(session, rows)).rejects.toThrow()
})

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
    expect(runTrial(2, path)).toMatchObject({ untouched: ['photo', 'animal', 'water'], elapsedMs: 3000, complete: false })
    writeFileSync(path, JSON.stringify(record).replace('{', '{"consent":false,'))
    expect(runTrial(1, path).stdout).toBe('')
    writeFileSync(path, JSON.stringify({ ...record, name: 'private-name' }))
    const bad = runTrial(1, path)
    expect(bad.stderr.includes('private-name')).toBe(false)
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

test('soil depth hints require a valid nonempty return from the other pinned worksheet and never reassign answers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'depth-trial-'))
  try {
    const kit = join(root, 'kit')
    await groundPractice('examples', kit)
    const survey = example()
    const steps = groundExercises.map(({ id }, index) => ({ ...survey.steps[index]!, task: id }))
    const trial = reviewTrial({ ...survey, profile: 'grower-ground-v1', steps })
    const { planSha256, visitSha256 } = JSON.parse(readFileSync(join(kit, 'soil/200/soil-walk.json'), 'utf8'))
    const reading = { index: 0, readingId: 'depth-200', probeId: 'probe-a', calibrationId: 'meter-a', depthMm: 200,
      eastM: 500001, northM: 4100005, positionBoundM: 0.15, measuredAtMs: 1796641210000, clockBoundMs: 200,
      waterPpm: 145001, errorPpm: 10000 }
    const saved = { version: 1, planSha256, visitSha256, readings: [reading] }
    mkdirSync(join(root, 'soil'))
    const target = join(root, 'soil/450.json')
    async function check(data: unknown) {
      writeFileSync(target, JSON.stringify(data))
      const review = await reviewGroundReturns(trial, kit, root)
      expect(review.results[3]!.status).toBe('missing')
      expect(review.allFilesMatch).toBe(false)
      expect(readFileSync(target, 'utf8')).toBe(JSON.stringify(data))
      return review.results[4]!
    }
    expect(await check(saved)).toMatchObject({ status: 'invalid', validatedDepthMm: 200 })
    for (const bad of [{ ...saved, readings: [] }, { ...saved, planSha256: '0'.repeat(64) },
      { ...saved, visitSha256: '0'.repeat(64) }, { ...saved, readings: [reading, reading] },
      { ...saved, readings: [{ ...reading, depthMm: 250 }] }, { ...saved, privateName: 'private' }]) {
      const row = await check(bad)
      expect(row.status).toBe('invalid')
      expect(row).not.toHaveProperty('validatedDepthMm')
    }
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

test('interpretation results stay separate from collection, including interruptions and undeclared participants', () => {
  const original = example()
  const steps = reviewExercises.map(({ id }, index) => ({ ...original.steps[index]!, task: id }))
  const input = { ...original, profile: 'grower-review-v2', steps }
  expect(reviewTrial(input)).toMatchObject({ complete: true, completed: 5, participantVerified: false, fieldAcceptanceVerified: false })
  expect(reviewTrial({ ...input, steps: steps.slice(0, 3) })).toMatchObject({ complete: false, untouched: ['fence-length', 'herd-map'] })
  const legacy = { ...input, profile: 'grower-review-v1', steps: steps.map(step => step.task === 'fence-length' ? { ...step, task: 'fence-map' } : step) }
  expect(reviewTrial(legacy)).toMatchObject({ profile: 'grower-review-v1', complete: true })
  expect(() => reviewTrial({ ...legacy, profile: input.profile })).toThrow()
  for (const profile of ['grower-ground-v1', 'grower-walkthrough-v1', 'grower-review-v1']) expect(() => reviewTrial({ ...input, profile })).toThrow()
  expect(() => reviewTrial({ ...input, steps: [...steps.slice(0, 4), original.steps[4]] })).toThrow()
})

test('fixed post-walk kit includes the operator receipts and excludes blind working files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-kit-'))
  try {
    const directory = join(root, 'ready')
    const kit = await groundPractice('examples', directory, true)
    expect(kit).toMatchObject({ profile: 'grower-review-v2', files: 20, synthetic: true })
    const files = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')).files as { path: string, sha256: string }[]
    expect(files.some(f => /blind|probe-card|herd-sheet|soil-walk/.test(f.path))).toBe(false)
    const receipts = readFileSync(join(directory, 'receipts.txt'), 'utf8')
    for (const name of ['pests', 'fence']) {
      const sha = files.find(f => f.path === name + '/manifest.json')!.sha256
      expect(receipts).toContain(name + ' ' + sha + '\n')
    }
    const fence = JSON.parse(readFileSync(join(directory, 'fence/manifest.json'), 'utf8'))
    const report = fence.files.find((f: { path: string }) => f.path === 'report.json')
    expect(files.find(f => f.path === 'fence/report.json')?.sha256).toBe(report.sha256)
    expect(JSON.parse(readFileSync(join(directory, 'fence/report.json'), 'utf8'))).toMatchObject({ lengthMm: 32000, unknownMm: 9000 })
    expect(readFileSync(join(directory, 'herd/occluded.svg'), 'utf8')).toContain('18 cells unknown')
    const examples = join(root, 'examples')
    for (const dir of ['harvest', 'herd', 'registration', 'roots', 'fence', 'pests'])
      cpSync(join('examples', dir), join(examples, dir), { recursive: true })
    const soil = join(examples, 'roots/checks/450.json')
    writeFileSync(soil, readFileSync(soil, 'utf8') + '\n')
    const changed = join(root, 'changed')
    await expect(groundPractice(examples, changed, true)).rejects.toThrow('Unknown ground practice material')
    expect(existsSync(changed)).toBe(false)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('water review preserves unattempted tasks and separates reported observations from proof of field performance', () => {
  const original = example()
  const steps = waterExercises.map(({ id }, index) => ({ ...original.steps[index]!, task: id }))
  const water = { ...original, profile: 'grower-water-v1', mode: 'grower-observed', steps }
  expect(reviewTrial(water)).toMatchObject({ complete: true, completed: 5, syntheticTasks: true, participantVerified: false, fieldAcceptanceVerified: false })
  expect(reviewTrial({ ...water, steps: steps.slice(0, 2) })).toMatchObject({ complete: false, untouched: ['water-coverage', 'repeat-flight', 'shutdown'] })
  expect(() => reviewTrial({ ...water, steps: original.steps })).toThrow()
  expect(() => reviewTrial({ ...water, steps: steps.toReversed() })).toThrow()
  expect(() => reviewTrial({ ...water, consent: false })).toThrow()
})

test('ground review requires one tap per visible practice animal even when the count is right', async () => {
  const root = mkdtempSync(join(tmpdir(), 'herd-practice-'))
  try {
    const kit = join(root, 'kit')
    await groundPractice('examples', kit)
    const survey = example()
    const steps = groundExercises.map(({ id }, index) => ({ ...survey.steps[index]!, task: id }))
    const trial = reviewTrial({ ...survey, profile: 'grower-ground-v1', steps })
    const reference = JSON.parse(readFileSync('examples/herd/marks.json', 'utf8'))
    const review = async (marks: { x: number, y: number }[]) => {
      writeFileSync(join(root, 'herd-marks.json'), JSON.stringify({ ...reference, marks }))
      return (await reviewGroundReturns(trial, kit, root)).results.find(row => row.task === 'herd')
    }
    const four = reference.marks.slice(0, 4)
    expect(await review([...four, { x: 149, y: 120 }])).toMatchObject({
      status: 'different', differences: ['multiple-northwest', 'missing-southwest'],
    })
    expect(await review([...four, { x: 0, y: 0 }])).toMatchObject({
      status: 'different', differences: ['missing-southwest', 'off-animal'],
    })
    expect(await review([{ x: 81, y: 320 }, ...four.reverse()])).toMatchObject({ status: 'matched' })
    expect(await review([...reference.marks, { x: 639, y: 399 }])).toMatchObject({ status: 'different', differences: ['off-animal'] })
    writeFileSync(join(kit, 'herd/view.png'), 'substitute')
    await expect(review(reference.marks)).rejects.toThrow('Wrong practice input')
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('group reviews retain setbacks, count sessions and time only unassisted completions', () => {
  const first = example()
  const second = example()
  second.disposition = 'would-decline'
  second.steps[0]!.durationMs++
  second.steps[1]!.hints = 2
  second.steps[2]!.result = 'incomplete'
  second.steps[2]!.confusion = 'language'
  const pack = (value: unknown) => JSON.stringify(value)
  const summary = summarizeTrials([pack(first), pack(second)])
  expect(summary).toMatchObject({ sessions: 2, complete: true, partial: 0, participantVerified: false, fieldAcceptanceVerified: false })
  expect(summary.responses['would-decline']).toBe(1)
  expect(summary.taskOutcomes).toEqual({ allWithoutHints: 1, allWithHints: 0, notAllCompleted: 1 })
  expect(summary.tasks[0]).toMatchObject({ medianUnassistedMs: 1000.5, unassisted: 2 })
  expect(summary.tasks[1]).toMatchObject({ hints: 2, unassisted: 1 })
  expect(summary.tasks[2]).toMatchObject({ incomplete: 1, confusion: { language: 1 } })
  expect(pack(summary)).not.toMatch(/"steps"|"consent"|"durationMs"/)
  expect(summarizeTrials([pack(second), pack(first)])).toEqual(summary)
  for (const patch of [{}, { mode: 'grower-observed' }, { revision: 'd'.repeat(40) }, { consent: false }])
    expect(() => summarizeTrials([pack(first), pack({ ...first, ...patch })])).toThrow()
  const one = pack(first)
  for (const bad of [[], [one], [one, JSON.stringify(Object.fromEntries(Object.entries(first).reverse()), null, 2)],
    [one, pack(second).replace('{', '{"consent":false,')], [one, pack(second).replace('1001', '1001.00000000000001')]])
    expect(() => summarizeTrials(bad)).toThrow()
})

test('whole-session results cannot be inferred from the best individual task counts', () => {
  const first = example(), second = example(), stopped = example(), finished = example()
  first.steps[1]!.hints = 1
  second.steps[0]!.hints = 1
  stopped.steps[2]!.result = 'interrupted'
  finished.steps[0]!.requests = 1
  finished.steps[0]!.corrections = 1
  finished.disposition = 'not-asked'
  const pair = summarizeTrials([JSON.stringify(first), JSON.stringify(second)])
  expect(pair.tasks.every(task => task.unassisted > 0)).toBe(true)
  expect(pair.taskOutcomes).toEqual({ allWithoutHints: 0, allWithHints: 2, notAllCompleted: 0 })
  const partial = { ...first, steps: first.steps.slice(0, 1) }
  const mixed = summarizeTrials([first, second, stopped, finished, partial].map(row => JSON.stringify(row)))
  expect(mixed.partial).toBe(3)
  expect(mixed.taskOutcomes).toEqual({ allWithoutHints: 1, allWithHints: 2, notAllCompleted: 2 })
})

function withPartialSessions(check: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'private-reviews-'))
  try {
    for (const result of ['incomplete', 'interrupted'])
      writeFileSync(join(dir, result + '.json'), JSON.stringify({ ...example(), disposition: 'not-asked', steps: [{ ...example().steps[0], result }] }))
    check(dir)
  }
  finally { rmSync(dir, { recursive: true, force: true }) }
}

test('Buddy reports every partial session without scoring unattempted tasks', () => {
  withPartialSessions((dir) => {
    const group = runTrial(2, dir, '--group')
    expect(group).toMatchObject({ partial: 2, complete: false, responses: { 'not-asked': 2 } })
    expect(group.tasks[0]).toMatchObject({ interrupted: 1, incomplete: 1, medianUnassistedMs: null })
    expect(group.tasks[1].unattempted).toBe(2)
  })
})

test('Buddy refuses an individual kit in group review', () => {
  withPartialSessions((dir) => {
    const error = runTrial(1, dir, '--group', '--kit', dir)
    expect(error.stderr.includes(dir)).toBe(false)
  })
})

test('Buddy refuses the entire group when a private note is present', () => {
  withPartialSessions((dir) => {
    writeFileSync(join(dir, 'private-note.txt'), 'private-note')
    const error = runTrial(1, dir, '--group')
    expect(error.stderr.includes('private-note')).toBe(false)
    expect(error.stderr.includes(dir)).toBe(false)
  })
})

test('private group pairs by exact report stem and separates missing, changed and invalid answers from ratings', async () => {
  const root = mkdtempSync(join(tmpdir(), 'private-ground-'))
  const reports = join(root, 'reports'), returns = join(root, 'downloads'), kit = join(root, 'kit')
  const one = join(returns, 'private-one'), two = join(returns, 'private-two')
  try {
    await groundPractice('examples', kit)
    const survey = example()
    const steps = groundExercises.map(({ id }, i) => ({ ...survey.steps[i]!, task: id }))
    const full = { ...survey, profile: 'grower-ground-v1', steps }
    const partial = { ...full, steps: steps.slice(0, 2), disposition: 'not-asked' }
    mkdirSync(reports)
    writeFileSync(join(reports, 'private-two.json'), JSON.stringify(partial))
    writeFileSync(join(reports, 'private-one.json'), JSON.stringify(full))
    mkdirSync(one, { recursive: true })
    const review = () => reviewTrialFolder(reports, kit, returns)
    await expect(review()).rejects.toThrow()
    mkdirSync(two)
    writeFileSync(join(one, 'pests.csv'), 'private invalid entry')
    const blank = readFileSync(join(kit, 'fence/checks.csv'), 'utf8')
    writeFileSync(join(one, 'fence.csv'), blank)
    writeFileSync(join(two, 'fence.csv'), blank.replace('01,unchecked', '01,present').replace('02,unchecked', '02,absent'))
    const result = runTrial(2, reports, '--group', '--kit', kit, '--returns', returns)
    expect(result).toEqual((await review()).summary)
    expect(result).toMatchObject({ sessions: 2, complete: false, partial: 1, participantVerified: false,
      fieldAcceptanceVerified: false, returns: { sessionsWithAllFilesMatched: 0, sessionLinkVerified: false } })
    expect(result.returns.files[0]).toMatchObject({ path: 'pests.csv', missing: 1, invalid: 1 })
    expect(result.taskOutcomes).toEqual({ allWithoutHints: 1, allWithHints: 0, notAllCompleted: 1 })
    expect(result.returns.taskOutcomesWithAllFilesMatched).toEqual({ allWithoutHints: 0, allWithHints: 0, notAllCompleted: 0 })
    expect(result.returns.files[1]).toMatchObject({ path: 'fence.csv', matched: 1, different: 1 })
    expect(result.returns.tasks[1]).toEqual({ task: 'fence', completedWithMatch: 0, completedWithoutMatch: 1, matchedWithoutCompletion: 1 })
    expect(JSON.stringify(result)).not.toMatch(/private|sha256|span-01|observer-b/)
    await expect(reviewTrialFolder(reports, undefined, returns)).rejects.toThrow()
    writeFileSync(join(two, 'private-note.txt'), 'private')
    await expect(review()).rejects.toThrow()
    rmSync(join(two, 'private-note.txt'))
    symlinkSync(kit, join(two, 'soil'))
    await expect(review()).rejects.toThrow()
    rmSync(two, { recursive: true })
    symlinkSync(one, two)
    await expect(review()).rejects.toThrow()
    rmSync(two)
    mkdirSync(two)
    writeFileSync(join(reports, 'private-two.json'), JSON.stringify(full))
    await expect(review()).rejects.toThrow()
    writeFileSync(join(reports, 'private-two.json'), JSON.stringify({ ...partial, mode: 'grower-observed' }))
    await expect(review()).rejects.toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 60000)

test('separate soil decisions from depth reasoning, delayed returns and aerial water trials', () => {
  const base = example()
  const steps = irrigationExercises.map(({ id }, i) => ({ ...base.steps[i]!, task: id }))
  const first = { ...base, profile: irrigationProfile, steps }
  const second = structuredClone(first)
  second.steps[0]!.result = 'incomplete'
  second.steps[0]!.confusion = 'interpretation'
  second.steps[4]!.hints = 1
  const report = reviewTrial(second)
  expect(report).toMatchObject({ completed: 4, unassisted: 3, fieldAcceptanceVerified: false, participantVerified: false })
  const summary = summarizeTrials([JSON.stringify(first), JSON.stringify(second)])
  expect(summary.tasks[0]).toMatchObject({ id: 'soil-action', incomplete: 1, confusion: { interpretation: 1 } })
  expect(summary.tasks[1]).toMatchObject({ id: 'soil-layers', unassisted: 2 })
  expect(summary.tasks[4]).toMatchObject({ id: 'soil-return', completed: 2, unassisted: 1, hints: 1 })
  expect(reviewTrial({ ...first, steps: steps.slice(0, 3) }).untouched).toEqual(['soil-gap', 'soil-return'])
  expect(() => reviewTrial({ ...first, steps: steps.toReversed() })).toThrow()
  expect(() => reviewTrial({ ...first, profile: 'grower-water-v1' })).toThrow()
  expect(() => summarizeTrials([JSON.stringify(first), JSON.stringify(base)])).toThrow()
})
