import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Public core operations with genuine current native tokens, Gates and SQLite.
// Capacity responses expose no other owner, intent or execution locator.
test('native execution capacity distinguishes retained owner conflicts from other eligible owners', async () => {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-execution-quota-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/execution-quota.ts`,
    inheritEnv: true,
    timeoutMs: 60_000,
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native two-owner finite execution quota and private refusal semantics')
}, 70_000)
