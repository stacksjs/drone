import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Public core operations with genuine current native tokens, Gates and SQLite.
// Capacity responses expose no other owner, intent or execution locator.
test('native execution preflight shares finite checks through actual native settlement', async () => {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-execution-check-budget-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/execution-check-budget.ts`,
    inheritEnv: true,
    timeoutMs: 60_000,
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native execution preflight shared timeout and actual settlement budget')
}, 70_000)
