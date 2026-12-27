import { expect } from 'bun:test'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectStream, ISOLATED_BUNFIG, reapPidGroup, runBoundedProcess, waitForClose } from './spawn-isolated'

export async function qualifyPurgeProcessRecovery(stage: 'unlink-before-result-commit' | 'aliases-before-result-commit' | 'directory-before-result-commit' = 'unlink-before-result-commit'): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'drone-incident-access-purge-process-'))
  let child: ChildProcess | undefined
  try {
    const config = join(root, 'bunfig.toml'); await writeFile(config, ISOLATED_BUNFIG)
    const args = ['--no-install', `--config=${config}`, '--no-env-file', `${import.meta.dir}/../fixtures/public-safety-access/purge-process.ts`]
    const env = { ...process.env, APP_ENV: 'test', NODE_ENV: 'test', APP_DEBUG: 'false', DEBUG: 'false', DB_CONNECTION: 'sqlite', DB_DATABASE_PATH: join(root, 'access.sqlite') }
    const running = spawn(process.execPath, [...args, 'create', stage], { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    child = running
    const onOverflow = () => reapPidGroup(running.pid, 'SIGKILL')
    const output = collectStream(running.stdout, undefined, onOverflow), errors = collectStream(running.stderr, undefined, onOverflow), exited = waitForClose(running)
    output.catch(() => {}); errors.catch(() => {})
    const deadline = performance.now() + 90000
    while (!await Bun.file(join(root, 'purge-process-paused.json')).exists() && running.exitCode === null && running.signalCode === null && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
    if (!await Bun.file(join(root, 'purge-process-paused.json')).exists()) { reapPidGroup(running.pid, 'SIGKILL'); await exited; throw new Error(`Actual unlink/result COMMIT barrier was not observed\n${await output}\n${await errors}`) }
    reapPidGroup(running.pid, 'SIGKILL'); await exited; await Promise.all([output, errors])
    const { code, stdout, stderr, timedOut } = await runBoundedProcess(process.execPath, [...args, 'recover', stage], { cwd: root, env: { ...env, MANAGED_REUSE_DATABASE: '1' }, timeoutMs: 75_000 })
    expect(timedOut).toBe(false)
    expect(code, `${stdout}\n${stderr}`).toBe(0)
    expect(stdout).toContain(`PASS genuine SIGKILL ${stage}`)
  }
  finally {
    if (child) { reapPidGroup(child.pid, 'SIGKILL'); await waitForClose(child) }
    await rm(root, { recursive: true, force: true })
  }
}
