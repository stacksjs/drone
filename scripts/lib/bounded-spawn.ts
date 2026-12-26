import { spawn, spawnSync, type ChildProcess, type SpawnOptions, type SpawnSyncOptionsWithBufferEncoding, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from 'node:child_process'
import { reapProcessGroup } from '../reap-process'

export const DEFAULT_SPAWN_TIMEOUT_MS = 60_000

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
    exited,
    stdout: child.stdout,
    stderr: child.stderr,
    kill: signal => child.kill(signal),
  }
}

export interface DetachedCommandOptions extends Omit<SpawnOptions, 'detached' | 'stdio'> {
  timeoutMs?: number
  captureStdout?: boolean
  stdoutFd?: number | 'ignore' | 'inherit'
}

/**
 * Runs a short-lived command in a detached POSIX process group with a strict
 * watchdog timeout and guaranteed process-group cleanup.
 */
export async function runDetachedCommand(
  command: string,
  args: readonly string[],
  options: DetachedCommandOptions = {},
): Promise<{ exitCode: number | null, stdout: string, timedOut: boolean }> {
  const { timeoutMs = 30_000, captureStdout = false, stdoutFd = 'inherit', ...spawnOptions } = options
  const child = spawnDetached(command, args, {
    ...spawnOptions,
    stdio: ['ignore', captureStdout ? 'pipe' : stdoutFd, 'inherit'],
  })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    reapProcessGroup(child, 'SIGKILL')
  }, timeoutMs)
  try {
    const stdoutPromise = captureStdout && child.stdout
      ? new Promise<string>((resolve, reject) => {
          const chunks: Buffer[] = []
          let settled = false
          const finish = () => {
            if (settled) return
            settled = true
            resolve(Buffer.concat(chunks).toString('utf8'))
          }
          child.stdout!.on('data', (chunk: Buffer | string) => chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk))
          child.stdout!.once('end', finish)
          child.stdout!.once('close', finish)
          child.stdout!.once('error', (err) => {
            if (settled) return
            settled = true
            reject(err)
          })
        })
      : Promise.resolve('')
    const [exitCode, stdout] = await Promise.all([child.exited, stdoutPromise])
    return { exitCode, stdout, timedOut }
  }
  finally {
    clearTimeout(timer)
    reapProcessGroup(child, 'SIGKILL')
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
