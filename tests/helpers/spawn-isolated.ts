import { spawn, spawnSync, type ChildProcess, type SpawnSyncOptions, type SpawnSyncOptionsWithBufferEncoding, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reapPidGroup } from '../../scripts/reap-process'

export { reapPidGroup }

/** Atomically writes a cross-process coordination/marker file so readers never observe partial JSON or truncated bytes. */
export function writeAtomicSync(filePath: string, data: string | Uint8Array): void {
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(tempPath, data)
    renameSync(tempPath, filePath)
  }
  catch (error) {
    try { unlinkSync(tempPath) } catch {}
    throw error
  }
}

/** Async atomic write for cross-process coordination/marker files. */
export async function writeAtomic(filePath: string, data: string | Uint8Array): Promise<void> {
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tempPath, data)
    await rename(tempPath, filePath)
  }
  catch (error) {
    try { await rm(tempPath, { force: true }) } catch {}
    throw error
  }
}

export const ISOLATED_BUNFIG = 'preload=[]\n[install]\nauto="disable"\n'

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
  pid?: number
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  timedOut: boolean
  error?: NodeJS.ErrnoException
}

const DEFAULT_MAX_STREAM_BYTES = 16 * 1024 * 1024

export async function collectWebStream(
  stream: ReadableStream<Uint8Array> | null | undefined,
  maxBytes = DEFAULT_MAX_STREAM_BYTES,
  onOverflow?: () => void,
): Promise<string> {
  if (!stream) return ''
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {})
        onOverflow?.()
        throw new RangeError(`Process web stream exceeded ${maxBytes} bytes`)
      }
      chunks.push(value)
    }
  }
  finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength }
  return new TextDecoder('utf-8').decode(merged)
}

export function collectStream(stream: NodeJS.ReadableStream | null, maxBytes = DEFAULT_MAX_STREAM_BYTES, onOverflow?: () => void): Promise<string> {
  if (!stream) return Promise.resolve('')
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let totalBytes = 0
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks, totalBytes).toString('utf8'))
    }
    stream.on('data', (chunk: Buffer | string) => {
      if (settled) return
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      totalBytes += buf.byteLength
      if (totalBytes > maxBytes) {
        settled = true
        onOverflow?.()
        reject(new RangeError(`Process stream exceeded ${maxBytes} bytes`))
        return
      }
      chunks.push(buf)
    })
    stream.once('end', finish)
    stream.once('close', finish)
    stream.once('error', (err) => {
      if (settled) return
      settled = true
      reject(err)
    })
  })
}

export function waitForClose(child: ChildProcess): Promise<number | null> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.exitCode)
  return new Promise(resolve => {
    let settled = false
    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      resolve(code)
    }
    child.once('close', code => finish(code))
    child.once('error', () => finish(child.exitCode))
  })
}

export function waitForExit(child: ChildProcess): Promise<[number | null, NodeJS.Signals | null]> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve([child.exitCode, child.signalCode])
  }
  return new Promise(resolve => {
    let settled = false
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return
      settled = true
      resolve([code, signal])
    }
    child.once('close', (code, signal) => finish(code, signal))
    child.once('error', () => finish(child.exitCode, child.signalCode))
  })
}

function attachCloseTracker(child: ChildProcess): {
  wait: () => Promise<{ code: number | null, signal: NodeJS.Signals | null, error?: NodeJS.ErrnoException }>
} {
  let done = child.exitCode !== null || child.signalCode !== null
  let result: { code: number | null, signal: NodeJS.Signals | null, error?: NodeJS.ErrnoException } = {
    code: child.exitCode,
    signal: child.signalCode,
  }
  const waiters: Array<(value: typeof result) => void> = []
  const settle = (next: typeof result) => {
    if (done) return
    done = true
    result = next
    for (const resolve of waiters.splice(0)) resolve(result)
  }
  child.once('error', (error: NodeJS.ErrnoException) => {
    settle({ code: child.exitCode, signal: child.signalCode, error })
  })
  child.once('close', (code, signal) => {
    settle({ code, signal })
  })
  return {
    wait: () => done ? Promise.resolve(result) : new Promise(resolve => { waiters.push(resolve) }),
  }
}

interface BoundedProcessOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  stdin?: string | Uint8Array | null
  timeoutMs?: number
}

function collectBytes(stream: NodeJS.ReadableStream | null, maxBytes = DEFAULT_MAX_STREAM_BYTES, onOverflow?: () => void): Promise<Uint8Array> {
  if (!stream) return Promise.resolve(new Uint8Array(0))
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let totalBytes = 0
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      resolve(new Uint8Array(Buffer.concat(chunks, totalBytes)))
    }
    stream.on('data', (chunk: Buffer | string) => {
      if (settled) return
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      totalBytes += buf.byteLength
      if (totalBytes > maxBytes) {
        settled = true
        onOverflow?.()
        reject(new RangeError(`Process binary stream exceeded ${maxBytes} bytes`))
        return
      }
      chunks.push(buf)
    })
    stream.once('end', finish)
    stream.once('close', finish)
    stream.once('error', (err) => {
      if (settled) return
      settled = true
      reject(err)
    })
  })
}

interface BoundedBinaryResult {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: Uint8Array
  stderr: string
  timedOut: boolean
  error?: NodeJS.ErrnoException
}

/**
 * Runs any command or native binary inside a detached POSIX process group,
 * draining stdout and stderr concurrently to avoid pipe deadlocks and always
 * reaping the entire process group on timeout, error, or exit.
 */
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
  const tracker = attachCloseTracker(child)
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
    const onOverflow = () => reapPidGroup(pid, 'SIGKILL')
    const [closed, stdout, stderr] = await Promise.all([
      tracker.wait(),
      collectBytes(child.stdout, DEFAULT_MAX_STREAM_BYTES, onOverflow),
      collectStream(child.stderr, DEFAULT_MAX_STREAM_BYTES, onOverflow),
    ])
    return {
      code: closed.code,
      signal: closed.signal,
      stdout,
      stderr: stderr || closed.error?.message || '',
      timedOut,
      ...(closed.error ? { error: closed.error } : {}),
    }
  }
  finally {
    clearTimeout(timer)
    reapPidGroup(pid, 'SIGKILL')
    await tracker.wait()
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
  const tracker = attachCloseTracker(child)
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
    const onOverflow = () => reapPidGroup(pid, 'SIGKILL')
    const [closed, stdout, stderr] = await Promise.all([
      tracker.wait(),
      collectStream(child.stdout, DEFAULT_MAX_STREAM_BYTES, onOverflow),
      collectStream(child.stderr, DEFAULT_MAX_STREAM_BYTES, onOverflow),
    ])
    return {
      pid,
      code: closed.code,
      signal: closed.signal,
      stdout,
      stderr: stderr || closed.error?.message || '',
      timedOut,
      ...(closed.error ? { error: closed.error } : {}),
    }
  }
  finally {
    clearTimeout(timer)
    reapPidGroup(pid, 'SIGKILL')
    await tracker.wait()
  }
}

export async function runClosedStdoutProcess(
  command: string,
  args: readonly string[] = [],
  options: { cwd?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number, maxStderrBytes?: number } = {},
): Promise<{ code: number | null, stderr: string, timedOut: boolean, overflow: boolean }> {
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    env: options.env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const tracker = attachCloseTracker(child)
  child.stdout?.destroy()
  let stderr = '', overflow = false, timedOut = false
  const maxStderr = options.maxStderrBytes ?? 8192
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8')
    if (Buffer.byteLength(stderr) > maxStderr) {
      overflow = true
      reapPidGroup(child.pid, 'SIGKILL')
    }
  })
  const guard = setTimeout(() => {
    timedOut = true
    reapPidGroup(child.pid, 'SIGKILL')
  }, options.timeoutMs ?? 60_000)
  try {
    const closed = await tracker.wait()
    return { code: closed.code, stderr, timedOut, overflow }
  }
  finally {
    clearTimeout(guard)
    reapPidGroup(child.pid, 'SIGKILL')
    await tracker.wait()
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

/**
 * Runs a Bun test fixture inside a disposable temp directory with `preload=[]`
 * and a detached POSIX process group. Always reaps the entire process group
 * (`process.kill(-pid, 'SIGKILL')`) on timeout, error, or exit so grandchildren
 * and worker threads are never orphaned.
 */
export async function runIsolatedBun(options: IsolatedBunOptions): Promise<IsolatedBunResult> {
  const root = await mkdtemp(join(tmpdir(), options.prefix))
  let child: ChildProcess | undefined
  let tracker: ReturnType<typeof attachCloseTracker> | undefined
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
      DEBUG: 'false',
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
    tracker = attachCloseTracker(child)
    const pid = child.pid
    const timeoutMs = options.timeoutMs ?? 90_000
    timer = setTimeout(() => {
      timedOut = true
      reapPidGroup(pid, 'SIGKILL')
    }, timeoutMs)
    const onOverflow = () => reapPidGroup(pid, 'SIGKILL')
    const [closed, stdout, stderrRaw] = await Promise.all([
      tracker.wait(),
      collectStream(child.stdout, DEFAULT_MAX_STREAM_BYTES, onOverflow),
      collectStream(child.stderr, DEFAULT_MAX_STREAM_BYTES, onOverflow),
    ])
    const stderr = stderrRaw || closed.error?.message || ''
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
      pid,
      code: closed.code,
      signal: closed.signal,
      stdout,
      stderr,
      timedOut,
      ...(closed.error ? { error: closed.error } : {}),
    }
    if (options.verify) await options.verify(result, root)
    return result
  }
  finally {
    if (timer) clearTimeout(timer)
    if (child) {
      reapPidGroup(child.pid, 'SIGKILL')
      if (tracker) await tracker.wait()
    }
    await rm(root, { recursive: true, force: true })
  }
}
