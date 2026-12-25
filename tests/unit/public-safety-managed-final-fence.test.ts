import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Real AFTER UPDATE OF operation_nonce triggers target the final captured fence, later than the transition-trigger qualification.
test('managed final captured nonce fence observes post-trigger phase and generation before filesystem effects', async () => {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-managed-final-fence-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/managed-final-fence.ts`,
    inheritEnv: true,
    timeoutMs: 105_000,
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  for (const phase of ['prepared', 'complete']) {
    for (const fault of ['nonce', 'generation', 'state'])
      expect(stdout).toContain(`PASS actual B final nonce UPDATE AFTER trigger ${phase} ${fault}`)
  }
}, 120_000)
