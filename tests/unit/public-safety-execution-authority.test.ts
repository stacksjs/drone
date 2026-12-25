import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Public core operations with native personal tokens/Gates/SQL; actual shared words
// supplement the domain result as a credit oracle, not an alternate producer or Auth.
test('native revocation during an actual observer blocks the next producer credit', async () => {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-execution-authority-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/execution-authority.ts`,
    inheritEnv: true,
    timeoutMs: 60_000,
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native original-owner revocation across the actual observer credit gap')
}, 70_000)
