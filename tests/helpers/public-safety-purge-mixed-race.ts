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

export async function qualifyPurgeMixedFreezeRace(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'drone-incident-access-purge-mixed-race-')), children: ChildProcess[] = []
  try {
    const config = join(root, 'bunfig.toml'); await writeFile(config, ISOLATED_BUNFIG)
    function run(mode: string, kind?: string) {
      const child = spawn(process.execPath, ['--no-install', `--config=${config}`, '--no-env-file', `${import.meta.dir}/../fixtures/public-safety-access/purge-mixed-race.ts`, mode, ...(kind ? [kind] : [])], {
        cwd: root,
        env: { ...process.env, APP_ENV: 'test', NODE_ENV: 'test', DB_CONNECTION: 'sqlite', DB_DATABASE_PATH: join(root, 'access.sqlite'), MANAGED_REUSE_DATABASE: mode === 'create' ? '0' : '1' },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      children.push(child)
      const timer = setTimeout(() => { reapPidGroup(child.pid, 'SIGKILL') }, 75000)
      const result = Promise.all([waitForClose(child), collectStream(child.stdout), collectStream(child.stderr)]).finally(() => clearTimeout(timer))
      return { child, result }
    }
    async function marker(name: string, running: ReturnType<typeof run>) {
      const deadline = Date.now() + 60000
      while (!existsSync(join(root, name)) && running.child.exitCode === null && running.child.signalCode === null && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
      if (!existsSync(join(root, name))) { reapPidGroup(running.child.pid, 'SIGKILL'); const [code, stdout, stderr] = await running.result; throw new Error(`Actual parallel marker ${name} missing (${code})\n${stdout}\n${stderr}`) }
    }
    const create = run('create')
    const [createCode, createOut, createErrors] = await create.result
    expect(createCode, `${createOut}\n${createErrors}`).toBe(0)
    const writers = []
    for (const kind of ['source', 'observation', 'review', 'member', 'managed', 'hold']) {
      const writer = run('writer', kind)
      writers.push({ ...writer, kind }); await marker(`mixed-ready-${kind}`, writer)
    }
    const accepter = run('accept')
    await marker('mixed-acceptor-paused', accepter)
    let stopped = false
    const deadline = Date.now() + 60000
    while (accepter.child.exitCode === null && accepter.child.signalCode === null && Date.now() < deadline) {
      const state = runTestSpawnSync('ps', ['-o', 'state=', '-p', String(accepter.child.pid)], { encoding: 'utf8', timeout: 5000 })
      if (state.status === 0 && state.stdout.trim().startsWith('T')) { stopped = true; break }
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect(stopped, 'Acceptance must hold actual common/scope SQLite write CAS in OS stopped state').toBe(true)
    await writeFile(join(root, 'mixed-acceptor-stopped-confirmed'), 'actual-stopped')
    await Promise.all(writers.map(writer => marker(`mixed-held-result-${writer.kind}`, writer)))
    if (accepter.child.pid) process.kill(accepter.child.pid, 'SIGCONT')
    const [acceptCode, acceptOut, acceptErrors] = await accepter.result
    expect(acceptCode, `${acceptOut}\n${acceptErrors}`).toBe(0)
    expect(acceptOut).toContain('PASS actual genuinely due C acceptance COMMIT')
    await writeFile(join(root, 'mixed-acceptance-commit-confirmed'), 'actual-commit-resolved')
    const results = await Promise.all(writers.map(async writer => ({ kind: writer.kind, result: await writer.result })))
    for (const { kind, result: [code, stdout, stderr] } of results) {
      expect(code, `${kind}\n${stdout}\n${stderr}`).toBe(0)
      expect(stdout).toContain(`PASS actual concurrent ${kind} public writer reaches held C CAS and fresh committed freeze refuses`)
    }
    const verify = run('verify')
    const [verifyCode, verifyOut, verifyErrors] = await verify.result
    expect(verifyCode, `${verifyOut}\n${verifyErrors}`).toBe(0)
    expect(verifyOut).toContain('PASS actual six-process mixed freeze matrix')
  }
  finally {
    for (const child of children) { reapPidGroup(child.pid, 'SIGKILL'); await waitForClose(child) }
    await rm(root, { recursive: true, force: true })
  }
}
