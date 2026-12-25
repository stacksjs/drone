import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { ISOLATED_BUNFIG, runBoundedProcess } from '../helpers/spawn-isolated'

for (const nativeRoutes of [false, true]) for (const scenario of ['limits', 'preflight', 'middleware', 'chunk', 'admission']) test(`native execution HTTP ${scenario} nativeRoutes=${nativeRoutes}`, async () => {
  const evidence = process.env.EXECUTION_HTTP_EVIDENCE
  if (evidence) await mkdir(resolve(evidence), { recursive: true, mode: 0o700 })
  const directory = await mkdtemp(join(evidence ? resolve(evidence) : tmpdir(), 'drone-incident-access-execution-http-limits-'))
  let settledExitCode: number | null = null, settledSignal: string | null = null
  let watchdogFired = false, completed = false
  let stdoutWritten = false, stderrWritten = false
  const began = performance.now()
  const report = (message: string, error = false) => {
    try { if (error) console.error(message); else console.log(message) }
    catch {} // Evidence delivery cannot replace a settled child verdict.
  }
  const retain = async (artifact: 'fixture.stdout' | 'fixture.stderr' | 'lifecycle.json', contents: string) => {
    try { await writeFile(join(directory, artifact), contents, { mode: 0o600, flag: 'wx' }); return true }
    catch {
      report(`HTTP_FIXTURE_EVIDENCE_UNAVAILABLE ${JSON.stringify({ scenario, nativeRoutes, artifact })}`, true)
      return false
    }
  }
  try {
    const config = join(directory, 'bunfig.toml'); await writeFile(config, ISOLATED_BUNFIG)
    report(JSON.stringify({ oracle: 'execution-http-fixture-start', scenario, nativeRoutes, parentBunVersion: Bun.version, childExecutable: process.execPath, timeoutMs: 35000 }))
    const { code, signal, stdout, stderr, timedOut } = await runBoundedProcess(
      process.execPath,
      ['--no-install', `--config=${config}`, '--no-env-file', `${import.meta.dir}/../fixtures/public-safety-access/execution-http-limits.ts`, scenario],
      {
        cwd: directory,
        env: { ...process.env, APP_ENV: 'test', NODE_ENV: 'test', DB_CONNECTION: 'sqlite', DB_DATABASE_PATH: join(directory, 'access.sqlite'), INCIDENT_NATIVE_ROUTES: String(nativeRoutes) },
        timeoutMs: 35_000,
      },
    )
    settledExitCode = code
    settledSignal = signal
    watchdogFired = timedOut
    for (const line of stdout.split('\n')) if (line.startsWith('{"oracle":')) report(line)
    stdoutWritten = await retain('fixture.stdout', stdout)
    stderrWritten = await retain('fixture.stderr', stderr)
    expect(code, JSON.stringify({ scenario, nativeRoutes, settledExitCode, signal, watchdogFired, elapsedMs: performance.now() - began })).toBe(0)
    expect(stdout.includes(`PASS native execution HTTP ${scenario} nativeRoutes=${nativeRoutes}`), 'HTTP fixture completion sentinel is missing; raw output is retained privately').toBe(true)
    completed = true
  }
  finally {
    const lifecycle = { scenario, nativeRoutes, settledExitCode, signal: settledSignal, timeoutMs: 35000, watchdogFired, elapsedMs: performance.now() - began, stdoutWritten, stderrWritten, completed }
    report(JSON.stringify({ oracle: 'execution-http-fixture-exit', ...lifecycle }))
    const lifecycleWritten = await retain('lifecycle.json', JSON.stringify(lifecycle, null, 2))
    if (completed && stdoutWritten && stderrWritten && lifecycleWritten) await rm(directory, { recursive: true, force: true })
    else report(`HTTP_FIXTURE_RETAINED ${directory}`, true)
  }
}, 40000)
