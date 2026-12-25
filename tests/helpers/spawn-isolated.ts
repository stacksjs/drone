import { spawn, spawnSync, type ChildProcess, type SpawnSyncOptions, type SpawnSyncOptionsWithBufferEncoding, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const ISOLATED_BUNFIG = 'preload=[]\n[install]\nauto="disable"\n'

export function reapPidGroup(pid: number | undefined, signal: NodeJS.Signals = 'SIGKILL'): void {
  if (typeof pid !== 'number' || pid <= 0) return
  try {
    process.kill(-pid, signal)
    return
  }
  catch {
    // Fall back to direct PID signaling when the child is not a process-group leader.
  }
  try {
    process.kill(pid, signal)
  }
  catch {
    // Process already exited.
  }
}

export interface IsolatedBunOptions {
  prefix: string
  script: string
  args?: readonly string[]
  bunArgs?: readonly string[]
  env?: Record<string, string | undefined>
  /** When true, merge `process.env` beneath the isolated test defaults and `env`. Defaults to false. */
  inheritEnv?: boolean
  /** SQLite filename inside the isolated temp dir (default: `access.sqlite`). Pass `null` to omit DB env vars. */
  dbFile?: string | null
  timeoutMs?: number
  setup?: (root: string) => Promise<void> | void
  /** Optional assertion hook run before the disposable temp dir is removed. */
  verify?: (result: IsolatedBunResult, root: string) => Promise<void> | void
  /** Optional log filter printed to stdout (matching existing execution diagnostics). */
  logPrefixes?: readonly string[]
  /** Optional stderr line prefixes forwarded to stderr. */
  stderrPrefixes?: readonly string[]
}

export interface IsolatedBunResult {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  timedOut: boolean
}

function collectStream(stream: NodeJS.ReadableStream | null): Promise<string> {
  if (!stream) return Promise.resolve('')
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    stream.on('data', (chunk: Buffer | string) => chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk))
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    stream.on('error', reject)
  })
}

async function waitForClose(child: ChildProcess): Promise<{ code: number | null, signal: NodeJS.Signals | null }> {
  if (child.exitCode !== null || child.signalCode !== null)
    return { code: child.exitCode, signal: child.signalCode }
  return await new Promise(resolve => {
    const onDone = (code: number | null, signal: NodeJS.Signals | null) => resolve({ code, signal })
    child.once('close', onDone)
    child.once('error', () => resolve({ code: child.exitCode, signal: child.signalCode }))
  })
}

/**
 * Runs a Bun test fixture inside a disposable temp directory with `preload=[]`
 * and a detached POSIX process group. Always reaps the entire process group
 * (`process.kill(-pid, 'SIGKILL')`) on timeout, error, or exit so grandchildren
 * and worker threads are never orphaned.
 */
export interface BoundedProcessOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  stdin?: string | Uint8Array | null
  timeoutMs?: number
}

/**
 * Runs any command or native binary inside a detached POSIX process group,
 * draining stdout and stderr concurrently to avoid pipe deadlocks and always
 * reaping the entire process group on timeout, error, or exit.
 */
function collectBytes(stream: NodeJS.ReadableStream | null): Promise<Uint8Array> {
  if (!stream) return Promise.resolve(new Uint8Array(0))
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    stream.on('data', (chunk: Buffer | string) => chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk))
    stream.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))))
    stream.on('error', reject)
  })
}

export interface BoundedBinaryResult {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: Uint8Array
  stderr: string
  timedOut: boolean
}

export async function runBoundedBinary(
  command: string,
  args: readonly string[] = [],
  options: BoundedProcessOptions = {},
): Promise<BoundedBinaryResult> {
  const hasStdin = options.stdin !== undefined && options.stdin !== null
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    env: options.env,
    detached: true,
    stdio: [hasStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  })
  const pid = child.pid
  let timedOut = false
  const timeoutMs = options.timeoutMs ?? 60_000
  const timer = setTimeout(() => {
    timedOut = true
    reapPidGroup(pid, 'SIGKILL')
  }, timeoutMs)
  try {
    if (hasStdin && child.stdin) {
      child.stdin.on('error', () => {})
      child.stdin.end(options.stdin)
    }
    const [closed, stdout, stderr] = await Promise.all([
      waitForClose(child),
      collectBytes(child.stdout),
      collectStream(child.stderr),
    ])
    return { code: closed.code, signal: closed.signal, stdout, stderr, timedOut }
  }
  finally {
    clearTimeout(timer)
    reapPidGroup(pid, 'SIGKILL')
    await waitForClose(child)
  }
}

export async function runBoundedProcess(
  command: string,
  args: readonly string[] = [],
  options: BoundedProcessOptions = {},
): Promise<IsolatedBunResult> {
  const hasStdin = options.stdin !== undefined && options.stdin !== null
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    env: options.env,
    detached: true,
    stdio: [hasStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  })
  const pid = child.pid
  let timedOut = false
  const timeoutMs = options.timeoutMs ?? 60_000
  const timer = setTimeout(() => {
    timedOut = true
    reapPidGroup(pid, 'SIGKILL')
  }, timeoutMs)
  try {
    if (hasStdin && child.stdin) {
      child.stdin.on('error', () => {})
      child.stdin.end(options.stdin)
    }
    const [closed, stdout, stderr] = await Promise.all([
      waitForClose(child),
      collectStream(child.stdout),
      collectStream(child.stderr),
    ])
    return { code: closed.code, signal: closed.signal, stdout, stderr, timedOut }
  }
  finally {
    clearTimeout(timer)
    reapPidGroup(pid, 'SIGKILL')
    await waitForClose(child)
  }
}

/**
 * Bounded `spawnSync` for unit/integration tests that always enforces a finite
 * timeout and `SIGKILL` escalation so stuck test helpers cannot wedge CI.
 */
export function runTestSpawnSync(command: string, args: readonly string[], options: SpawnSyncOptionsWithStringEncoding): SpawnSyncReturns<string>
export function runTestSpawnSync(command: string, args?: readonly string[], options?: SpawnSyncOptionsWithBufferEncoding): SpawnSyncReturns<Buffer>
export function runTestSpawnSync(command: string, args?: readonly string[], options?: SpawnSyncOptions): SpawnSyncReturns<string | Buffer>
export function runTestSpawnSync(
  command: string,
  args: readonly string[] = [],
  options?: SpawnSyncOptions,
): SpawnSyncReturns<string | Buffer> {
  return spawnSync(command, [...args], {
    timeout: 120_000,
    killSignal: 'SIGKILL',
    ...options,
  })
}

export async function runIsolatedBun(options: IsolatedBunOptions): Promise<IsolatedBunResult> {
  const root = await mkdtemp(join(tmpdir(), options.prefix))
  let child: ChildProcess | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  try {
    const config = join(root, 'bunfig.toml')
    await writeFile(config, ISOLATED_BUNFIG)
    if (options.setup) await options.setup(root)
    const dbEnv: Record<string, string> = options.dbFile === null
      ? {}
      : {
          DB_CONNECTION: 'sqlite',
          DB_DATABASE_PATH: join(root, options.dbFile ?? 'access.sqlite'),
        }
    const env: NodeJS.ProcessEnv = {
      ...(options.inheritEnv ? process.env : {}),
      APP_ENV: 'test',
      APP_DEBUG: 'false',
      NODE_ENV: 'test',
      ...dbEnv,
      ...(options.env ?? {}),
    }
    const argv = [
      ...(options.bunArgs ?? []),
      '--no-install',
      `--config=${config}`,
      '--no-env-file',
      options.script,
      ...(options.args ?? []),
    ]
    child = spawn(process.execPath, argv, {
      cwd: root,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const pid = child.pid
    const timeoutMs = options.timeoutMs ?? 90_000
    timer = setTimeout(() => {
      timedOut = true
      reapPidGroup(pid, 'SIGKILL')
    }, timeoutMs)
    const [closed, stdout, stderr] = await Promise.all([
      waitForClose(child),
      collectStream(child.stdout),
      collectStream(child.stderr),
    ])
    if (options.logPrefixes?.length) {
      for (const line of stdout.split('\n')) {
        if (options.logPrefixes.some(prefix => line.startsWith(prefix)))
          process.stdout.write(`${line}\n`)
      }
    }
    if (options.stderrPrefixes?.length) {
      for (const line of stderr.split('\n')) {
        if (options.stderrPrefixes.some(prefix => line.startsWith(prefix)))
          process.stderr.write(`${line}\n`)
      }
    }
    const result: IsolatedBunResult = {
      code: closed.code,
      signal: closed.signal,
      stdout,
      stderr,
      timedOut,
    }
    if (options.verify) await options.verify(result, root)
    return result
  }
  finally {
    if (timer) clearTimeout(timer)
    if (child) {
      reapPidGroup(child.pid, 'SIGKILL')
      await waitForClose(child)
    }
    await rm(root, { recursive: true, force: true })
  }
}
