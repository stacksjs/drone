import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Actual Buddy, native persisted account, RBAC and minted token. This does not
// establish a production identity provider or a physical incident operation.
test('generic dashboard model routes cannot bypass the incident data boundary', async () => {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/exposure.ts`,
    inheritEnv: true,
    timeoutMs: 110_000,
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native generic model routes')
}, 120_000)
