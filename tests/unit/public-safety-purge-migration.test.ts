import { expect, test } from 'bun:test'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectStream, ISOLATED_BUNFIG, reapPidGroup, runBoundedProcess, waitForClose } from '../helpers/spawn-isolated'

// Every old state is produced with immutable published B services and actual SQLite/filesystem.
// Interrupted/blocked states use fresh-process public reconciliation after genuine SIGKILL barriers.
for (const state of ['complete', 'intent', 'prepared', 'interrupted', 'blocked']) test(`native purge migrations preserve actual published B ${state} evidence`, async () => {
  const root = await mkdtemp(join(tmpdir(), 'drone-incident-access-purge-migration-'))
  let active: ChildProcess | undefined
  try {
    const config = join(root, 'bunfig.toml')
    await writeFile(config, ISOLATED_BUNFIG)
    const fixture = `${import.meta.dir}/../fixtures/public-safety-access/purge-migration.ts`
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      APP_ENV: 'test',
      APP_DEBUG: 'false',
      DEBUG: 'false',
      NODE_ENV: 'test',
      DB_CONNECTION: 'sqlite',
      DB_DATABASE_PATH: join(root, 'access.sqlite'),
    }
    async function run(mode: string) {
      const result = await runBoundedProcess(
        process.execPath,
        ['--no-install', `--config=${config}`, '--no-env-file', fixture, mode, state],
        { cwd: root, env, timeoutMs: 120_000 },
      )
      expect(result.timedOut).toBe(false)
      expect(result.code, `${mode} ${state}\n${result.stdout}\n${result.stderr}`).toBe(0)
      return result.stdout
    }
    await run('stage')
    if (state === 'complete') await run('seed')
    else {
      const child = active = spawn(
        process.execPath,
        ['--no-install', `--config=${config}`, '--no-env-file', fixture, 'seed', state],
        { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
      )
      const exited = waitForClose(child)
      const output = collectStream(child.stdout)
      const errors = collectStream(child.stderr)
      const deadline = performance.now() + 120_000
      while (!existsSync(join(root, 'kill-ready')) && child.exitCode === null && child.signalCode === null && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      expect(existsSync(join(root, 'kill-ready')), `${state}\n${child.exitCode === null && child.signalCode === null ? 'Native barrier not reached' : `${await output}\n${await errors}`}`).toBe(true)
      reapPidGroup(child.pid, 'SIGKILL')
      await exited
      expect(child.signalCode).toBe('SIGKILL')
      await Promise.all([output, errors])
      active = undefined
      if (state === 'interrupted' || state === 'blocked') await run('reconcile')
    }
    await run('capture')
    expect(await run('upgrade')).toContain(`PASS actual published B ${state} schema/data upgrade is lossless`)
  }
  finally {
    if (active) {
      reapPidGroup(active.pid, 'SIGKILL')
      await waitForClose(active)
    }
    await rm(root, { recursive: true, force: true })
  }
}, 240000)
