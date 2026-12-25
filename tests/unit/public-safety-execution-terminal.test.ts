import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Public core operations with genuine current native tokens, Gates and SQLite.
// Capacity responses expose no other owner, intent or execution locator.
test('native execution releases a failed terminal observer without discarding the candidate', async () => {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-execution-terminal-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/execution-terminal.ts`,
    inheritEnv: true,
    timeoutMs: 120_000,
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native failed terminal observer cleanup preserves completed candidate')
}, 150_000)
