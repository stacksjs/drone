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

export async function qualifyPurgeStoppedWriter(stage: 'between-stages' | 'held-prepare' | 'held-publish' = 'between-stages'): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'drone-incident-access-purge-writer-')), children: ChildProcess[] = []
  try {
    const config = join(root, 'bunfig.toml'); await writeFile(config, ISOLATED_BUNFIG)
    function run(mode: string, reuse: boolean) {
      const child = spawn(process.execPath, ['--no-install', `--config=${config}`, '--no-env-file', `${import.meta.dir}/../fixtures/public-safety-access/purge-writer.ts`, mode, stage], {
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
    const writer = run('writer', false), deadline = Date.now() + 45000
    let accepter: ReturnType<typeof run> | undefined
    if (stage !== 'between-stages') {
      while (!existsSync(join(root, 'purge-writer.json')) && writer.child.exitCode === null && writer.child.signalCode === null && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
      expect(existsSync(join(root, 'purge-writer.json'))).toBe(true)
      accepter = run('accept', true)
    }
    while (!existsSync(join(root, 'purge-writer-paused.json')) && writer.child.exitCode === null && writer.child.signalCode === null && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
    if (!existsSync(join(root, 'purge-writer-paused.json'))) { reapPidGroup(writer.child.pid, 'SIGKILL'); const [code, stdout, stderr] = await writer.result; throw new Error(`Actual B writer barrier missing (${code})\n${stdout}\n${stderr}`) }
    let stopped = false
    while (writer.child.exitCode === null && writer.child.signalCode === null && Date.now() < deadline) {
      const state = runTestSpawnSync('ps', ['-o', 'state=', '-p', String(writer.child.pid)], { encoding: 'utf8', timeout: 5000 })
      if (state.status === 0 && state.stdout.trim().startsWith('T')) { stopped = true; break }
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect(stopped, 'Marker must be followed by actual OS stopped state before the competing operation').toBe(true)
    await writeFile(join(root, 'writer-stopped-confirmed'), 'stopped')
    accepter ??= run('accept', true)
    const [acceptCode, acceptOut, acceptErrors] = await accepter.result
    expect(acceptCode, `${acceptOut}\n${acceptErrors}`).toBe(0)
    if (writer.child.pid) process.kill(writer.child.pid, 'SIGCONT')
    const [writerCode, writerOut, writerErrors] = await writer.result
    expect(writerCode, `${writerOut}\n${writerErrors}`).toBe(0)
    expect(writerOut).toContain(stage === 'between-stages' ? 'PASS actual stopped B live writer refuses payload' : `PASS actual stopped B ${stage} write authority finishes`)
    const finish = run('finish', true)
    const [finishCode, finishOut, finishErrors] = await finish.result
    expect(finishCode, `${finishOut}\n${finishErrors}`).toBe(0)
    expect(finishOut).toContain('PASS actual accepted prepared B purge converges')
  }
  finally {
    for (const child of children) { reapPidGroup(child.pid, 'SIGKILL'); await waitForClose(child) }
    await rm(root, { recursive: true, force: true })
  }
}
