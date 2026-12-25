import { expect } from 'bun:test'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ISOLATED_BUNFIG, reapPidGroup, runTestSpawnSync } from './spawn-isolated'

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

export async function qualifyPurgeExecutorRace(stage: 'held-claim' | 'stale-read'): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'drone-incident-access-purge-race-')), children: ChildProcess[] = []
  try {
    const config = join(root, 'bunfig.toml'); await writeFile(config, ISOLATED_BUNFIG)
    function run(mode: string, reuse: boolean) {
      const child = spawn(process.execPath, ['--no-install', `--config=${config}`, '--no-env-file', `${import.meta.dir}/../fixtures/public-safety-access/purge-race.ts`, mode, stage], {
        cwd: root,
        env: { ...process.env, APP_ENV: 'test', NODE_ENV: 'test', DB_CONNECTION: 'sqlite', DB_DATABASE_PATH: join(root, 'access.sqlite'), MANAGED_REUSE_DATABASE: reuse ? '1' : '0' },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      children.push(child)
      const timer = setTimeout(() => { reapPidGroup(child.pid, 'SIGKILL') }, 75000)
      const result = Promise.all([waitForClose(child), collectStream(child.stdout), collectStream(child.stderr)]).finally(() => clearTimeout(timer))
      return { child, result }
    }
    const setup = run('create', false)
    const [setupCode, setupOutput, setupErrors] = await setup.result
    expect(setupCode, `${setupOutput}\n${setupErrors}`).toBe(0)
    const first = run('first', true), deadline = Date.now() + 45000
    while (!existsSync(join(root, 'purge-race-paused.json')) && first.child.exitCode === null && first.child.signalCode === null && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
    if (!existsSync(join(root, 'purge-race-paused.json'))) { reapPidGroup(first.child.pid, 'SIGKILL'); const [code, stdout, stderr] = await first.result; throw new Error(`Actual ${stage} barrier not observed (${code})\n${stdout}\n${stderr}`) }
    let stopped = false
    while (first.child.exitCode === null && first.child.signalCode === null && Date.now() < deadline) {
      const state = runTestSpawnSync('ps', ['-o', 'state=', '-p', String(first.child.pid)], { encoding: 'utf8', timeout: 5000 })
      if (state.status === 0 && state.stdout.trim().startsWith('T')) { stopped = true; break }
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect(stopped, 'Marker must be followed by actual OS stopped state before the competing operation').toBe(true)
    const second = run('second', true)
    const [secondCode, secondOutput, secondErrors] = await second.result
    expect(secondCode, `${secondOutput}\n${secondErrors}`).toBe(0)
    if (first.child.pid) process.kill(first.child.pid, 'SIGCONT')
    const [firstCode, firstOutput, firstErrors] = await first.result
    expect(firstCode, `${firstOutput}\n${firstErrors}`).toBe(0)
    const finish = run('finish', true)
    const [finishCode, finishOutput, finishErrors] = await finish.result
    expect(finishCode, `${finishOutput}\n${finishErrors}`).toBe(0)
    expect(finishOutput).toContain(`PASS actual competing ${stage} executors converge`)
  }
  finally {
    for (const child of children) { reapPidGroup(child.pid, 'SIGKILL'); await waitForClose(child) }
    await rm(root, { recursive: true, force: true })
  }
}
