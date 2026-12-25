import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Current coordinator authority and real accepted inventory are tested together, without changing the accepted policy or copying an ACL.
test('revoking a noncustody member before build or after ready preserves accepted purge delegation', async () => {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-purge-membership-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/purge-membership.ts`,
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  for (const phase of ['before-build', 'after-ready'])
    expect(stdout).toContain(`PASS actual current coordinator revoke ${phase}`)
}, 180_000)
