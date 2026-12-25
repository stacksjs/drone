import { spawnSync, type SpawnSyncOptionsWithBufferEncoding, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from 'node:child_process'

export const DEFAULT_SPAWN_TIMEOUT_MS = 60_000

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
