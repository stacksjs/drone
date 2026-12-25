import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Genuine Auth/SQL through separate native app bundles catches split incarnation
// state. It does not qualify complete server/Docker packaging or Worker lifecycle.
test('native workspace scope survives independent application bundles', async () => {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-scope-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/workspace-incarnation.ts`,
    inheritEnv: true,
    timeoutMs: 110_000,
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native workspace scope across independently bundled application entries')
}, 120_000)
