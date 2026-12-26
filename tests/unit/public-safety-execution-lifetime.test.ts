import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { ISOLATED_BUNFIG, runBoundedProcess } from '../helpers/spawn-isolated'

for (const mode of ['completed', 'canceled', 'quarantine']) test(`native execution lifetime ${mode}`, async () => {
  const evidence = process.env.EXECUTION_LIFETIME_EVIDENCE
  if (evidence) await mkdir(resolve(evidence), { recursive: true, mode: 0o700 })
  const root = await mkdtemp(join(evidence ? resolve(evidence) : tmpdir(), 'drone-incident-access-execution-lifetime-'))
  let settledExitCode: number | null = null, settledSignal: string | null = null
  const began = performance.now()
  let deadlineFired = false, completed = false
  let stdoutWritten = false, stderrWritten = false
  const retain = async (artifact: 'fixture.stdout' | 'fixture.stderr' | 'lifecycle.json', value: string) => {
    try { await writeFile(join(root, artifact), value, { mode: 0o600, flag: 'wx' }); return true }
    catch { console.error('LIFETIME_FIXTURE_EVIDENCE_UNAVAILABLE', JSON.stringify({ mode, artifact })); return false }
  }
  try {
    const config = join(root, 'bunfig.toml'); await writeFile(config, ISOLATED_BUNFIG)
    console.log(JSON.stringify({ oracle: 'lifetime-fixture-start', mode, timeoutMs: 90000, parentBunVersion: Bun.version, childExecutable: process.execPath }))
    const { code, signal, stdout, stderr, timedOut } = await runBoundedProcess(
      process.execPath,
      ['--no-install', `--config=${config}`, '--no-env-file', `${import.meta.dir}/../fixtures/public-safety-access/execution-lifetime.ts`, mode],
      {
        cwd: root,
        env: { APP_ENV: 'test', APP_DEBUG: 'false', DEBUG: 'false', NODE_ENV: 'test', DB_CONNECTION: 'sqlite', DB_DATABASE_PATH: join(root, 'access.sqlite') },
        timeoutMs: 90_000,
      },
    )
    settledExitCode = code
    settledSignal = signal
    deadlineFired = timedOut
    for (const line of stdout.split('\n')) if (line.startsWith('{"oracle":')) console.log(line)
    stdoutWritten = await retain('fixture.stdout', stdout)
    stderrWritten = await retain('fixture.stderr', stderr)
    expect(code, `${stdout}\n${stderr}`).toBe(0)
    expect(stdout).toContain(`PASS native execution lifetime ${mode}`)
    completed = true
  }
  finally {
    const lifecycle = { mode, exitCode: settledExitCode, signal: settledSignal, timeoutMs: 90000, deadlineFired, elapsedMs: performance.now() - began, stdoutWritten, stderrWritten, completed }
    console.log(JSON.stringify({ oracle: 'lifetime-fixture-exit', ...lifecycle }))
    const lifecycleWritten = await retain('lifecycle.json', JSON.stringify(lifecycle, null, 2))
    if (completed && stdoutWritten && stderrWritten && lifecycleWritten) await rm(root, { recursive: true, force: true })
    else console.error('LIFETIME_FIXTURE_RETAINED', root)
  }
}, 100000)
