import { expect } from 'bun:test'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ISOLATED_BUNFIG, reapPidGroup, runBoundedProcess } from './spawn-isolated'

function collectStream(stream: NodeJS.ReadableStream | null): Promise<string> {
  if (!stream) return Promise.resolve('')
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    stream.on('data', (chunk: Buffer | string) => chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk))
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    stream.on('error', reject)
  })
}

function waitForClose(child: ChildProcess): Promise<number | null> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.exitCode)
  return new Promise(resolve => {
    child.once('close', code => resolve(code))
    child.once('error', () => resolve(child.exitCode))
  })
}

export async function qualifyPurgeProcessRecovery(stage: 'unlink-before-result-commit' | 'aliases-before-result-commit' | 'directory-before-result-commit' = 'unlink-before-result-commit'): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'drone-incident-access-purge-process-'))
  let child: ChildProcess | undefined
  try {
    const config = join(root, 'bunfig.toml'); await writeFile(config, ISOLATED_BUNFIG)
    const args = ['--no-install', `--config=${config}`, '--no-env-file', `${import.meta.dir}/../fixtures/public-safety-access/purge-process.ts`]
    const env = { ...process.env, APP_ENV: 'test', NODE_ENV: 'test', DB_CONNECTION: 'sqlite', DB_DATABASE_PATH: join(root, 'access.sqlite') }
    const running = spawn(process.execPath, [...args, 'create', stage], { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    child = running
    const output = collectStream(running.stdout), errors = collectStream(running.stderr), exited = waitForClose(running)
    const deadline = Date.now() + 90000
    while (!await Bun.file(join(root, 'purge-process-paused.json')).exists() && running.exitCode === null && running.signalCode === null && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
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
