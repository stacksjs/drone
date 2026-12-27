import { runIsolatedBun } from './spawn-isolated'

/**
 * Await one guarded native fixture. Elapsed time includes output drain; the
 * deadline marker and observed signal are separate facts, not a causal verdict.
 */
export async function runPurgeQualificationFixture(name: string, timeoutMs: number): Promise<{ code: number, stdout: string, stderr: string, lifecycle: Readonly<{ pid: number, timeoutMs: number, deadlineFired: boolean, elapsedMs: number, signal: string | number | null }> }> {
  if (!['purge', 'purge-history', 'purge-faults', 'purge-critical', 'purge-budget', 'purge-capacity', 'purge-sql', 'purge-relations', 'purge-seal', 'purge-bounds', 'purge-mixed', 'purge-namespace-identity'].includes(name)) throw new Error('Unknown qualification fixture')
  const started = performance.now()
  const result = await runIsolatedBun({
    prefix: `drone-incident-access-${name}-`,
    script: `${import.meta.dir}/../fixtures/public-safety-access/${name}.ts`,
    inheritEnv: true,
    timeoutMs,
  })
  const elapsedMs = performance.now() - started
  const code = result.code ?? 1
  const lifecycle = Object.freeze({ pid: result.pid ?? 0, timeoutMs, deadlineFired: result.timedOut, elapsedMs, signal: result.signal })
  if (result.timedOut) console.error('PURGE_FIXTURE_DEADLINE', JSON.stringify({ fixture: name, timeoutMs, elapsedMs, requestedSignal: 'SIGKILL' }))
  if (code !== 0) console.error('PURGE_FIXTURE_EXIT', JSON.stringify({ fixture: name, code, ...lifecycle }))
  return { code, stdout: result.stdout, stderr: result.stderr, lifecycle }
}
