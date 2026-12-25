import { expect, test } from 'bun:test'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ISOLATED_BUNFIG, reapPidGroup, runBoundedProcess, runIsolatedBun, runTestSpawnSync } from '../helpers/spawn-isolated'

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

// Public functions with native Auth/SQLite/files catch lifecycle/byte regressions, not hardware power loss.
test('native managed dataset commits ownership before source-derived bytes and reconciles read-only', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-managed-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/managed.ts`,
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS actual native managed source-derived dataset publication')
}, 180000)

// Real native query instrumentation observes persisted effects without replacing a dependency.
test('native managed fences refuse reset, late expiry and revocation and retain SQL failure outcomes', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-managed-critical-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/managed-critical.ts`,
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS actual B critical fences, expiry, SQL rollback, late read authorization and CAS')
}, 180000)

// Native connection retirement is terminal for each fixture process, not a garbage-collection availability promise.
test('actual managed prepare and publish nonce fences refuse native close and reset', async () => {
  for (const phase of ['prepared-close', 'prepared-reset', 'complete-close', 'complete-reset']) {
    const { code, stdout, stderr, timedOut } = await runIsolatedBun({
      prefix: 'drone-incident-access-managed-retirement-',
      script: `${import.meta.dir}/../fixtures/public-safety-access/managed-critical.ts`,
      args: [phase],
      inheritEnv: true,
      timeoutMs: 165_000,
    })
    expect(timedOut).toBe(false)
    expect(code, `${phase}\n${stdout}\n${stderr}`).toBe(0)
    expect(stdout).toContain(`PASS actual B ${phase.replace('-', ' ')} refuses late synchronous filesystem stage`)
  }
}, 180000)

// Actual process death and fresh native recovery catch SQL/FS ambiguity; they do not emulate power loss.
test('managed attempts survive process death without recreating a lost writer', async () => {
  for (const stage of ['intent-committed', 'zero-before-commit', 'ownership-committed', 'complete-before-commit', 'lost-response']) {
    const root = await mkdtemp(join(tmpdir(), 'drone-incident-access-managed-process-'))
    let child: ChildProcess | undefined
    try {
      const config = join(root, 'bunfig.toml'); await writeFile(config, ISOLATED_BUNFIG)
      const args = ['--no-install', `--config=${config}`, '--no-env-file', `${import.meta.dir}/../fixtures/public-safety-access/managed-process.ts`]
      const env = { ...process.env, APP_ENV: 'test', NODE_ENV: 'test', DB_CONNECTION: 'sqlite', DB_DATABASE_PATH: join(root, 'access.sqlite') }
      const running = spawn(process.execPath, [...args, 'create', stage], { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      child = running
      const output = collectStream(running.stdout), errors = collectStream(running.stderr), exited = waitForClose(running)
      const deadline = Date.now() + 60000
      while (!await Bun.file(join(root, 'managed-pause.json')).exists() && running.exitCode === null && running.signalCode === null && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
      if (!await Bun.file(join(root, 'managed-pause.json')).exists()) {
        reapPidGroup(running.pid, 'SIGKILL'); await exited
        throw new Error(`${stage} did not reach the actual barrier\n${await output}\n${await errors}`)
      }
      reapPidGroup(running.pid, 'SIGKILL'); await exited; await Promise.all([output, errors])
      const { code, stdout, stderr, timedOut } = await runBoundedProcess(process.execPath, [...args, 'recover', stage], { cwd: root, env, timeoutMs: 75_000 })
      expect(timedOut).toBe(false)
      expect(code, `${stage}\n${stdout}\n${stderr}`).toBe(0)
      expect(stdout).toContain(`PASS real child kill ${stage}`)
    }
    finally {
      if (child) { reapPidGroup(child.pid, 'SIGKILL'); await waitForClose(child) }
      await rm(root, { recursive: true, force: true })
    }
  }
}, 180000)

// The public native function seam catches access and real namespace drift, not a privileged hostile host.
test('managed native role matrix and binary integrity preserve unknown data', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-managed-matrix-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/managed-matrix.ts`,
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS actual managed role/scope matrix')
}, 180000)

// Real registered-inode mutations exercise partial/alias interpretation, not an observed crash window.
test('managed recovery classifies registered partial and manifest alias states without writes', async () => {
  for (const stage of ['partial-payload', 'pending-manifest', 'two-aliases']) {
    const root = await mkdtemp(join(tmpdir(), 'drone-incident-access-managed-alias-'))
    let child: ChildProcess | undefined
    try {
      const config = join(root, 'bunfig.toml'); await writeFile(config, ISOLATED_BUNFIG)
      const args = ['--no-install', `--config=${config}`, '--no-env-file', `${import.meta.dir}/../fixtures/public-safety-access/managed-process.ts`]
      const env = { ...process.env, APP_ENV: 'test', NODE_ENV: 'test', DB_CONNECTION: 'sqlite', DB_DATABASE_PATH: join(root, 'access.sqlite') }
      const running = spawn(process.execPath, [...args, 'create', stage], { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      child = running
      const output = collectStream(running.stdout), errors = collectStream(running.stderr), exited = waitForClose(running)
      const deadline = Date.now() + 60000
      while (!await Bun.file(join(root, 'managed-pause.json')).exists() && running.exitCode === null && running.signalCode === null && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
      if (!await Bun.file(join(root, 'managed-pause.json')).exists()) { reapPidGroup(running.pid, 'SIGKILL'); await exited; throw new Error(`${stage}\n${await output}\n${await errors}`) }
      reapPidGroup(running.pid, 'SIGKILL'); await exited; await Promise.all([output, errors])
      const { code, stdout, stderr, timedOut } = await runBoundedProcess(process.execPath, [...args, 'recover', stage], { cwd: root, env, timeoutMs: 75_000 })
      expect(timedOut).toBe(false)
      expect(code, `${stage}\n${stdout}\n${stderr}`).toBe(0)
      expect(stdout).toContain(`PASS controlled registered-inode fixture ${stage}`)
    }
    finally {
      if (child) { reapPidGroup(child.pid, 'SIGKILL'); await waitForClose(child) }
      await rm(root, { recursive: true, force: true })
    }
  }
}, 180000)

// Stopped real B transactions prove write-lock fencing, and committed public reconciliation invalidates a paused live handle.
test('managed real writer authority fences competing reconciliation in both filesystem phases', async () => {
  for (const stage of ['held-prepare', 'held-publish', 'generation-claim']) {
    const root = await mkdtemp(join(tmpdir(), 'drone-incident-access-managed-writer-'))
    let child: ChildProcess | undefined
    try {
      const config = join(root, 'bunfig.toml'); await writeFile(config, ISOLATED_BUNFIG)
      const args = ['--no-install', `--config=${config}`, '--no-env-file', `${import.meta.dir}/../fixtures/public-safety-access/managed-process.ts`]
      const env = { ...process.env, APP_ENV: 'test', NODE_ENV: 'test', DB_CONNECTION: 'sqlite', DB_DATABASE_PATH: join(root, 'access.sqlite') }
      const running = spawn(process.execPath, [...args, 'create', stage], { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      child = running
      const output = collectStream(running.stdout), errors = collectStream(running.stderr), exited = waitForClose(running)
      const deadline = Date.now() + 60000
      while (!await Bun.file(join(root, 'managed-process.json')).exists() && running.exitCode === null && running.signalCode === null && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
      if (!await Bun.file(join(root, 'managed-process.json')).exists()) { reapPidGroup(running.pid, 'SIGKILL'); await exited; throw new Error(`${stage}\n${await output}\n${await errors}`) }
      const contenderPromise = runBoundedProcess(process.execPath, [...args, 'contend', stage], { cwd: root, env: { ...env, MANAGED_REUSE_DATABASE: '1' }, timeoutMs: 75_000 })
      let stopped = false
      while (running.exitCode === null && running.signalCode === null && Date.now() < deadline) {
        const state = runTestSpawnSync('ps', ['-o', 'state=', '-p', String(running.pid)], { encoding: 'utf8', timeout: 5000 })
        if (state.status === 0 && state.stdout.trim().startsWith('T')) { stopped = true; break }
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      expect(stopped, `${stage} must hold actual OS stopped state before the competing command`).toBe(true)
      // The child's marker precedes self-SIGSTOP. This acknowledgment prevents a lost early SIGCONT.
      await writeFile(join(root, 'writer-stopped-confirmed'), 'stopped')
      const { code: contenderCode, stdout: contenderOut, stderr: contenderError, timedOut: contenderTimedOut } = await contenderPromise
      expect(contenderTimedOut).toBe(false)
      expect(contenderCode, `${stage}\n${contenderOut}\n${contenderError}`).toBe(0)
      expect(contenderOut).toContain(stage === 'generation-claim' ? 'PASS real public reconciliation commits new generation' : `PASS real public reconciler cannot write during ${stage}`)
      if (running.pid) process.kill(running.pid, 'SIGCONT')
      expect(await exited, `${stage}\n${await output}\n${await errors}`).toBe(0)
      expect(await output).toContain(stage === 'generation-claim' ? 'PASS paused original live handle refuses committed reconciliation generation' : `PASS ${stage} completes after competing writer refusal`)
    }
    finally {
      if (child) { reapPidGroup(child.pid, 'SIGKILL'); await waitForClose(child) }
      await rm(root, { recursive: true, force: true })
    }
  }
}, 180000)

// The native migration seam proves a real old source DB upgrade and repeated generator no-op.
test('managed generated migrations preserve existing incident evidence', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-managed-upgrade-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/managed-migration.ts`,
    inheritEnv: true,
    timeoutMs: 150_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS actual archived B services create the pre-managed source schema')
  expect(stdout).toContain('PASS fresh current process applies real B+C migrations')
  expect(stdout).toContain('PASS managed generated schema upgrade preserves actual old source')
}, 180000)

// Real source-derived history crosses both page limits and preserves the original custody acceptance.
test('managed native history pages beyond one hundred artifacts and events', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-managed-pages-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/managed-pages.ts`,
    inheritEnv: true,
    timeoutMs: 540_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS actual101managed artifacts and105events paginate without source replay')
}, 600000)

// Actual wall time and native auth catch expired held content, without a clock replacement.
test('managed held expiry exposes only minimized custody aggregates', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-managed-expiry-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/managed-expiry.ts`,
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS real wall-clock held expiry denies all managed content')
}, 180000)

// Actual native schema/query instrumentation and public concurrent mutations exercise B continuity and common version authority.
test('managed native continuity refuses nonce phase and config drift and accounts for mixed public races', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-managed-additional-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/managed-additional.ts`,
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS additional native continuity, staged config and mixed public CAS qualification')
}, 180000)
