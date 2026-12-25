import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Actual core/Auth/Gates/SQL/Worker; terminal consumer ownership, not HTTP leak proof.
test('native terminal activation refuses thrown, rejected, timed out and denied consumers without retaining ownership', async () => {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-execution-terminal-activation-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/execution-terminal-activation.ts`,
    inheritEnv: true,
    timeoutMs: 90_000,
    logPrefixes: ['TERMINAL_ACTIVATION '],
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native terminal activation refuses failure and releases only its observer')
}, 100_000)
