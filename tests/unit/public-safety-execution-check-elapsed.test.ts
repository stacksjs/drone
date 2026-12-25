import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Public core operations with genuine current native tokens, Gates and SQLite.
// Capacity responses expose no other owner, intent or execution locator.
test('native execution check withholds work resolving after real canonical replay crosses its deadline', async () => {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-execution-check-elapsed-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/execution-check-elapsed.ts`,
    inheritEnv: true,
    timeoutMs: 60_000,
    logPrefixes: ['{"replayBeganMs"'],
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native execution check elapsed deadline across genuine synchronous replay')
}, 70_000)
