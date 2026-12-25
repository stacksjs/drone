import { afterEach, expect, test } from 'bun:test'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recordRuntimeDiagnostics } from '../../resources/functions/drone/diagnostics/bench'
import { exportDiagnostics, readDiagnosticsFile } from '../../resources/functions/drone/diagnostics/files'
import { parseDiagnosticsJournal, sealDiagnostic } from '../../resources/functions/drone/diagnostics/journal'
import { createDiagnosticsRecorder, openDiagnosticsRecorder } from '../../resources/functions/drone/diagnostics/recorder'
import { createDiagnosticsReplay, diagnoseDiagnostics } from '../../resources/functions/drone/diagnostics/replay'
import { runtimeProtocol } from '../../resources/functions/drone/runtime/protocol'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
async function folder() { const root = await mkdtemp(join(tmpdir(), 'drone-exit-')); roots.push(root); return root }
const provenance = { firmwareSha256: '1'.repeat(64), configurationSha256: '2'.repeat(64), modelSha256: '3'.repeat(64), calibrationSha256: '4'.repeat(64), runtimeProtocol: 1 as const }

/** Compile the real runtime with one fault added to its host program, then record it until it fails. */
async function recordFailure(statement: string) {
  const root = await folder(), project = join(root, 'project'), host = join(project, 'firmware/runtime/src/host.cpp')
  await cp('firmware/runtime', join(project, 'firmware/runtime'), { recursive: true })
  const source = await readFile(host, 'utf8'), anchor = 'runtime.tick(next, next);'
  expect(source.split(anchor)).toHaveLength(2)
  await writeFile(host, `#include <csignal>\n${source.replace(anchor, `${anchor}\n            if (next >= 8000) ${statement}`)}`)
  const directory = join(root, 'run')
  await expect(recordRuntimeDiagnostics({ directory, project, ticks: 20, fault: 'none' })).rejects.toThrow()
  const path = join(directory, 'journal.ndjson')
  return { root, path, journal: await parseDiagnosticsJournal(await readDiagnosticsFile(path)) }
}

test('a runtime that aborts leaves its own signal, deadlines and last good status in the recording', async () => {
  const { root, path, journal } = await recordFailure('std::abort();')
  expect(journal.completion).toBe('host-error')
  expect(journal.footer!.exit).toEqual({ exitCode: 134, signal: 'SIGABRT', endedBy: 'runtime' })
  const { periodUs, deadlineUs, maxLatenessUs, freshnessUs, maxLeaseUs } = runtimeProtocol
  expect(journal.header.limits).toEqual({ periodUs, deadlineUs, maxLatenessUs, freshnessUs, maxLeaseUs })
  const replay = createDiagnosticsReplay(journal)
  expect(replay.advanceTo(7)).toMatchObject({ health: [], exit: null, latest: { sampleTimeUs: '7000' } })
  expect(replay.advanceTo(journal.footer!.atMs).health).toEqual(['host-error', 'runtime-crash'])
  expect(diagnoseDiagnostics(journal).checks.find(check => check.id === 'runtime-exit')).toEqual({ id: 'runtime-exit', state: 'fail', detail: 'crashed: SIGABRT' })
  const exported = await exportDiagnostics(path, join(root, 'export'))
  expect((await parseDiagnosticsJournal(await readDiagnosticsFile(exported.path))).footer).toEqual(journal.footer)
}, 120_000)

test('a nonzero exit without a signal is a crash too', async () => {
  const { journal } = await recordFailure('return 3;')
  expect(journal.footer!.exit).toEqual({ exitCode: 3, signal: null, endedBy: 'runtime' })
  expect(diagnoseDiagnostics(journal).replay.health).toContain('runtime-crash')
}, 120_000)

test('a hung runtime killed at the response deadline is never reported as its own crash', async () => {
  const { journal } = await recordFailure('for (;;) std::raise(SIGSTOP);')
  expect(journal.footer!.exit).toEqual({ exitCode: 137, signal: 'SIGKILL', endedBy: 'host' })
  expect(diagnoseDiagnostics(journal).replay.health).toEqual(['host-error', 'runtime-stopped-by-host'])
}, 120_000)

test('the exit result survives a full event window', async () => {
  const root = await folder(), recorder = await openDiagnosticsRecorder({ directory: join(root, 'run'), evidence: 'fixture', provenance, maxEvents: 1 })
  for (let at = 0; at < 3; at++) { recorder.append({ kind: 'tick', boardUs: String(at) }, at); await recorder.flush({ sync: false }) }
  await recorder.close('host-error', { exitCode: 139, signal: 'SIGSEGV', endedBy: 'runtime' })
  const journal = await parseDiagnosticsJournal(await readDiagnosticsFile(recorder.path))
  expect(journal.footer).toMatchObject({ written: 1, droppedCapacity: 2, exit: { signal: 'SIGSEGV' } })
})

test('version 1 stays readable and neither version accepts the other one\'s fields', async () => {
  const old = await readDiagnosticsFile('public/diagnostics/runtime-deadline.ndjson'), journal = await parseDiagnosticsJournal(old)
  expect(journal.header.version).toBe(1)
  expect(diagnoseDiagnostics(journal).checks.find(check => check.id === 'runtime-exit')).toMatchObject({ state: 'blocked', detail: 'not-recorded' })
  const lines = old.trimEnd().split('\n'), { hash, ...footer } = JSON.parse(lines.at(-1)!)
  void hash
  const { previousHash, ...rest } = footer
  const forged = await sealDiagnostic({ ...rest, exit: null, previousHash })
  await expect(parseDiagnosticsJournal(`${[...lines.slice(0, -1), JSON.stringify(forged)].join('\n')}\n`)).rejects.toThrow('Unsupported diagnostic fields')
  const storage = { write: async (_: Uint8Array, __: number, length: number) => length, sync: async () => {}, close: async () => {} }
  const header = { ...journal.header, runId: crypto.randomUUID() }
  await expect(createDiagnosticsRecorder({ header: { ...header, version: 2 }, storage })).rejects.toThrow('Unsupported diagnostic fields')
  const recorder = await createDiagnosticsRecorder({ header, storage })
  await expect(recorder.close('host-error', { exitCode: 1, signal: null, endedBy: 'runtime' })).rejects.toThrow('Version 1')
  await recorder.close()
})

test('exit results reject free text and impossible values', async () => {
  const root = await folder()
  for (const [index, exit] of [{ exitCode: 1, signal: 'secret token', endedBy: 'runtime' }, { exitCode: 999, signal: null, endedBy: 'runtime' }, { exitCode: 1, signal: null, endedBy: 'operator' }, { exitCode: 1, signal: null, endedBy: 'host', path: '/home' }].entries()) {
    const recorder = await openDiagnosticsRecorder({ directory: join(root, String(index)), evidence: 'fixture', provenance })
    await expect(recorder.close('host-error', exit as never)).rejects.toThrow()
    expect(recorder.stats().accepting).toBe(true)
    await recorder.close()
  }
})
