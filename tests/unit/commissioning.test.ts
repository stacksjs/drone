import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CommissioningPlan, CommissioningRecord, CommissioningResult } from '../../resources/functions/drone/diagnostics/commissioning'
import { commissioningChecks, parseCommissioningPlan, parseCommissioningRecord } from '../../resources/functions/drone/diagnostics/commissioning'
import { reviewCommissioningFolder } from '../../resources/functions/drone/diagnostics/commissioning-files'
import { recordRuntimeFrame } from '../../resources/functions/drone/diagnostics/journal'
import { openDiagnosticsRecorder } from '../../resources/functions/drone/diagnostics/recorder'
import type { DiagnosticHeader } from '../../resources/functions/drone/diagnostics/types'
import { commandFrame } from '../../resources/functions/drone/runtime/protocol'

// Authored files only. Nothing here was measured on an aircraft.
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const example = parseCommissioningPlan(await readFile('examples/commissioning/plan.json', 'utf8'))
const start = example.createdAtMs, day = 86400000

interface Options {
  plan?: Partial<CommissioningPlan>
  change?: (results: CommissioningResult[]) => void
  recording?: DiagnosticHeader['evidence'] | null
  omitExit?: boolean
}
async function folder(options: Options, work: (root: string, planSha256: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'drone-commissioning-'))
  try {
    const plan = { ...example, source: 'bench' as const, ...options.plan }, planText = JSON.stringify(plan)
    await writeFile(join(root, 'plan.json'), planText)
    const results = Object.entries(commissioningChecks).map(([check, names]) => ({
      check, measuredAtMs: start + day, measuredBy: 'bench A', instrument: 'logic analyser 1',
      readings: Object.fromEntries(names.map(name => [name, [example.accept[name]!.min, example.accept[name]!.max, example.accept[name]!.max]])),
      evidence: [{ path: `${check}.csv`, sha256: hash(check) }],
    })) as CommissioningResult[]
    for (const { check } of results) await writeFile(join(root, `${check}.csv`), check)
    options.change?.(results)
    const record: CommissioningRecord = { format: 'drone-commissioning-record', version: 1, planSha256: hash(planText), propellersRemoved: true, loadsDisabled: true, results }
    await writeFile(join(root, 'record.json'), JSON.stringify(record))
    if (options.recording !== null) {
      const recorder = await openDiagnosticsRecorder({ directory: join(root, 'run'), evidence: options.recording ?? 'board-capture', provenance: example.provenance })
      recorder.append({ kind: 'runtime', direction: 'rx', frame: recordRuntimeFrame({ ...commandFrame('hello', 1, 123n, 456n), kind: 'status', ticks: 1, sampleTimeUs: 1000n, flags: 67, stateBytes: 128, maxExecutionUs: 100 }) }, 1)
      await recorder.close('completed', options.omitExit ? null : { exitCode: 0, signal: null, endedBy: 'runtime' })
      await rename(recorder.path, join(root, 'journal.ndjson'))
    }
    await work(root, hash(planText))
  }
  finally { await rm(root, { recursive: true, force: true }) }
}
const outcome = async (options: Options, id: string, nowMs = start + 2 * day) => {
  let found: unknown
  await folder(options, async (root, planSha256) => {
    const report = await reviewCommissioningFolder(root, planSha256, nowMs)
    expect(report).toMatchObject({ recordComplete: false, commissioningReady: false, physicalFlightEnabled: false })
    found = report.checks.find(check => check.id === id)
  })
  return found
}

test('a complete record inside its limits is reported without enabling anything', async () => {
  await folder({}, async (root, planSha256) => {
    const report = await reviewCommissioningFolder(root, planSha256, start + 2 * day)
    expect(report.checks.filter(check => check.state !== 'pass')).toEqual([])
    expect(report).toMatchObject({ passed: 12, failed: 0, blocked: 0, recordComplete: true, measurementsVerified: false, commissioningReady: false, physicalFlightEnabled: false })
    // Measured on day 1 and valid for 30 days, so day 31 is the last one.
    expect((await reviewCommissioningFolder(root, planSha256, start + 31 * day)).recordComplete).toBe(true)
    expect((await reviewCommissioningFolder(root, planSha256, start + 31 * day + 1)).blocked).toBe(11)
  })
})

test('missing, failed, early, future and expired measurements each keep the record incomplete', async () => {
  expect(await outcome({ change: rows => rows.splice(rows.findIndex(row => row.check === 'physical-kill'), 1) }, 'physical-kill')).toEqual({ id: 'physical-kill', state: 'blocked', detail: 'not-measured' })
  const kill = (rows: CommissioningResult[]) => rows.find(row => row.check === 'physical-kill')!
  expect(await outcome({ change: (rows) => { kill(rows).readings.killToNeutralMs = [20, 201, 30] } }, 'physical-kill')).toEqual({ id: 'physical-kill', state: 'fail', detail: 'killToNeutralMs 201 is outside 0 to 200' })
  expect(await outcome({ change: (rows) => { kill(rows).measuredAtMs = start - 1 } }, 'physical-kill')).toMatchObject({ state: 'fail', detail: 'measured-before-plan' })
  expect(await outcome({ change: (rows) => { kill(rows).measuredAtMs = start + 3 * day } }, 'physical-kill')).toMatchObject({ state: 'fail', detail: 'measured-in-the-future' })
  expect(await outcome({}, 'physical-kill', start + 31 * day + 1)).toMatchObject({ state: 'blocked', detail: 'expired' })
})

test('a later good run cannot replace a failure under the same plan', async () => {
  const change = (rows: CommissioningResult[]) => {
    const good = rows.find(row => row.check === 'watchdog')!
    rows.push({ ...good, measuredAtMs: good.measuredAtMs - 1000, readings: { hangToNeutralMs: [50, 101, 50] } })
  }
  expect(await outcome({ change }, 'watchdog')).toMatchObject({ state: 'fail' })
})

test('the board recording must exist, come from a board and match the planned versions', async () => {
  expect(await outcome({ recording: null }, 'board-recording')).toMatchObject({ state: 'blocked', detail: 'not-recorded' })
  expect(await outcome({ omitExit: true }, 'board-recording')).toMatchObject({ state: 'blocked', detail: 'runtime-exit: not-recorded' })
  expect(await outcome({ recording: 'host-harness' }, 'board-recording')).toMatchObject({ state: 'blocked', detail: 'host-harness is not a board recording' })
  expect(await outcome({ plan: { provenance: { ...example.provenance, firmwareSha256: '9'.repeat(64) } } }, 'board-recording')).toEqual({ id: 'board-recording', state: 'fail', detail: 'differs from the plan: firmwareSha256' })
})

test('synthetic practice never completes a record', async () => {
  await folder({ plan: { source: 'synthetic' } }, async (root, planSha256) => {
    expect(await reviewCommissioningFolder(root, planSha256, start + 2 * day)).toMatchObject({ passed: 12, recordComplete: false, source: 'synthetic' })
  })
})

test('changed limits, changed evidence and linked files are refused', async () => {
  await folder({}, async (root, planSha256) => {
    await writeFile(join(root, 'rc-override.csv'), 'edited')
    expect((await reviewCommissioningFolder(root, planSha256, start + 2 * day)).checks.find(check => check.id === 'rc-override')).toMatchObject({ state: 'fail', detail: 'evidence-missing-or-changed: rc-override.csv' })
    await rm(join(root, 'rc-override.csv'))
    expect((await reviewCommissioningFolder(root, planSha256, start + 2 * day)).failed).toBe(1)
    await symlink(join(root, 'watchdog.csv'), join(root, 'rc-override.csv'))
    await expect(reviewCommissioningFolder(root, planSha256, start + 2 * day)).rejects.toThrow()
    const plan = JSON.parse(await readFile(join(root, 'plan.json'), 'utf8')) as CommissioningPlan
    plan.accept.killToNeutralMs!.max = 5000
    await writeFile(join(root, 'plan.json'), JSON.stringify(plan))
    await expect(reviewCommissioningFolder(root, planSha256, start + 2 * day)).rejects.toThrow('differs from the supplied digest')
    await expect(reviewCommissioningFolder(root, hash(JSON.stringify(plan)), start + 2 * day)).rejects.toThrow('belongs to another plan')
  })
})

test('plans and records reject unknown, partial and unsafe input', () => {
  const plan = (change: (value: Record<string, unknown>) => void) => () => { const value = structuredClone(example) as unknown as Record<string, unknown>; change(value); return parseCommissioningPlan(JSON.stringify(value)) }
  for (const change of [
    (v: Record<string, unknown>) => { v.extra = 1 }, (v: Record<string, unknown>) => { v.validDays = 91 }, (v: Record<string, unknown>) => { v.source = 'flight' },
    (v: Record<string, unknown>) => { delete (v.accept as Record<string, unknown>).overrideMs }, (v: Record<string, unknown>) => { (v.accept as Record<string, unknown>).overrideMs = { min: 2, max: 1 } },
  ]) expect(plan(change)).toThrow()
  const row = { check: 'watchdog', measuredAtMs: start, measuredBy: 'A', instrument: 'B', readings: { hangToNeutralMs: [1, 2, 3] }, evidence: [{ path: 'a.csv', sha256: '0'.repeat(64) }] }
  const record = (value: object, top: object = {}) => () => parseCommissioningRecord(JSON.stringify({ format: 'drone-commissioning-record', version: 1, planSha256: '0'.repeat(64), propellersRemoved: true, loadsDisabled: true, results: [{ ...row, ...value }], ...top }))
  expect(record({})().results).toHaveLength(1)
  for (const bad of [record({ check: 'arming' }), record({ evidence: [] }), record({ readings: { hangToNeutralMs: [1, 2] } }), record({ readings: { hangToNeutralMs: [1, 2, 2.5] } }),
    record({ evidence: [{ path: '../a.csv', sha256: '0'.repeat(64) }] }), record({ evidence: [{ path: 'Plan.json', sha256: '0'.repeat(64) }] }),
    record({}, { propellersRemoved: false }), record({}, { loadsDisabled: false })]) expect(bad).toThrow()
})

test('the command separates an incomplete record from unreadable input', async () => {
  const run = (...args: string[]) => spawnSync(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', ...args], { encoding: 'utf8', timeout: 30000 })
  const checked = run('commissioning:plan', 'examples/commissioning/plan.json')
  expect(checked.status).toBe(0)
  expect(JSON.parse(checked.stdout)).toMatchObject({ planSha256: hash(await readFile('examples/commissioning/plan.json', 'utf8')), plan: { source: 'synthetic' } })
  await folder({ recording: null }, async (root, planSha256) => {
    const review = run('commissioning:review', root, planSha256)
    expect(review.status).toBe(2)
    expect(JSON.parse(review.stdout)).toMatchObject({ recordComplete: false, commissioningReady: false })
    const other = run('commissioning:review', root, '0'.repeat(64))
    expect([other.status, other.stdout]).toEqual([1, ''])
  })
}, 70000)
