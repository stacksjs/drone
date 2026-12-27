import { spawn, spawnSync, type ChildProcess, type SpawnOptions, type SpawnSyncOptionsWithBufferEncoding, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from 'node:child_process'
import { reapProcessGroup } from '../reap-process'

const DEFAULT_SPAWN_TIMEOUT_MS = 60_000

/** Wait for a ChildProcess to close or error without rejecting on ENOENT or skipping cleanup. */
export function waitForClose(child: ChildProcess): Promise<[number | null, NodeJS.Signals | null]> {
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

export interface DetachedProcess {
  readonly pid: number
  readonly exitCode: number | null
  readonly signalCode: NodeJS.Signals | null
  readonly spawnError: Error | null
  readonly exited: Promise<number | null>
  readonly stdout: NodeJS.ReadableStream | null
  readonly stderr: NodeJS.ReadableStream | null
  kill: (signal?: NodeJS.Signals | number) => boolean
}

/**
 * Spawns a child in its own detached POSIX process group so `reapProcessGroup`
 * always terminates the entire process tree (including grandchildren).
 */
export function spawnDetached(
  command: string,
  args: readonly string[],
  options: Omit<SpawnOptions, 'detached'> = {},
): DetachedProcess {
  const child = spawn(command, [...args], { ...options, detached: true })
  let spawnError: Error | null = null
  const exited = new Promise<number | null>(resolve => {
    let settled = false
    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      resolve(code)
    }
    child.once('error', (error: Error) => {
      spawnError = error
      finish(child.exitCode)
    })
    if (child.exitCode !== null || child.signalCode !== null) {
      finish(child.exitCode)
      return
    }
    child.once('close', code => finish(code))
  })
  const pid = child.pid
  if (typeof pid !== 'number' || pid <= 0) {
    const detail = (spawnError as Error | null)?.message
    throw new Error(`Failed to spawn detached process: ${command}${detail ? ` (${detail})` : ''}`)
  }
  return {
    pid,
    get exitCode() {
      return child.exitCode
    },
    get signalCode() {
      return child.signalCode
    },
    get spawnError() {
      return spawnError
    },
    exited,
    stdout: child.stdout,
    stderr: child.stderr,
    kill: signal => child.kill(signal),
  }
}

interface DetachedCommandOptions extends Omit<SpawnOptions, 'detached' | 'stdio'> {
  timeoutMs?: number
  maxBytes?: number
  captureStdout?: boolean
  captureStderr?: boolean
  stdoutFd?: number | 'ignore' | 'inherit'
}

const DEFAULT_MAX_STREAM_BYTES = 16 * 1024 * 1024

function collectNodeStream(stream: NodeJS.ReadableStream | null, maxBytes = DEFAULT_MAX_STREAM_BYTES, onOverflow?: () => void): Promise<string> {
  if (!stream) return Promise.resolve('')
  return new Promise<string>((resolve, reject) => {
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
        reject(new RangeError(`Process output exceeded ${maxBytes} bytes`))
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

/**
 * Runs a short-lived command in a detached POSIX process group with a strict
 * watchdog timeout and guaranteed process-group cleanup.
 */
export async function runDetachedCommand(
  command: string,
  args: readonly string[],
  options: DetachedCommandOptions = {},
): Promise<{ exitCode: number | null, signal: NodeJS.Signals | null, stdout: string, stderr: string, timedOut: boolean }> {
  const { timeoutMs = 30_000, maxBytes = DEFAULT_MAX_STREAM_BYTES, captureStdout = false, captureStderr = false, stdoutFd = 'inherit', ...spawnOptions } = options
  const child = spawnDetached(command, args, {
    ...spawnOptions,
    stdio: ['ignore', captureStdout ? 'pipe' : stdoutFd, captureStderr ? 'pipe' : 'inherit'],
  })
  let timedOut = false
  const reap = () => reapProcessGroup(child, 'SIGKILL')
  const timer = setTimeout(() => {
    timedOut = true
    reap()
  }, timeoutMs)
  try {
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      captureStdout ? collectNodeStream(child.stdout, maxBytes, reap) : Promise.resolve(''),
      captureStderr ? collectNodeStream(child.stderr, maxBytes, reap) : Promise.resolve(''),
    ])
    return { exitCode, signal: child.signalCode, stdout, stderr: stderr || child.spawnError?.message || '', timedOut }
  }
  finally {
    clearTimeout(timer)
    reap()
    await child.exited
  }
}

/**
 * Bounded UTF-8 `spawnSync` wrapper that always enforces a timeout and `SIGKILL`
 * so qualification and benchmark scripts cannot hang indefinitely.
 */
export function runSpawnSync(
  command: string,
  args: readonly string[],
  options: Omit<SpawnSyncOptionsWithStringEncoding, 'encoding'> & { encoding?: BufferEncoding } = {},
): SpawnSyncReturns<string> {
  return spawnSync(command, [...args], {
    timeout: DEFAULT_SPAWN_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    ...options,
    encoding: options.encoding ?? 'utf8',
  })
}

/**
 * Bounded binary `spawnSync` wrapper that always enforces a timeout and `SIGKILL`.
 */
export function runSpawnSyncBuffer(
  command: string,
  args: readonly string[],
  options: SpawnSyncOptionsWithBufferEncoding = {},
): SpawnSyncReturns<Buffer> {
  return spawnSync(command, [...args], {
    timeout: DEFAULT_SPAWN_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    ...options,
  })
}

/**
 * Verifies a `spawnSync` result exited with `expectedStatus` and surfaces any
 * spawn error, signal termination (including timeout), or stderr detail.
 */
export function assertSpawnStatus<T extends string | Buffer>(
  result: SpawnSyncReturns<T>,
  expectedStatus: number,
  label = 'command',
): void {
  const stderr = typeof result.stderr === 'string'
    ? result.stderr.trim()
    : result.stderr ? result.stderr.toString('utf8').trim() : ''
  if (result.error) {
    throw new Error(`${label} failed to execute: ${result.error.message}${stderr ? ` (${stderr})` : ''}`)
  }
  if (result.signal) {
    throw new Error(`${label} terminated by signal ${result.signal}${stderr ? ` (${stderr})` : ''}`)
  }
  if (result.status !== expectedStatus) {
    throw new Error(`${label} exited with status ${String(result.status)} (expected ${expectedStatus})${stderr ? `: ${stderr}` : ''}`)
  }
}
