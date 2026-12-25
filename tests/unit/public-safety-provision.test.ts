import { expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Actual Buddy, native persisted account, RBAC and minted token. This does not
// establish a production identity provider or a physical incident operation.
test('local administrators provision existing incident operators without printing credentials', async () => {
  // Own a fresh fixture key rather than inheriting a developer or deployment secret.
  const appKey = `base64:${randomBytes(32).toString('base64')}`
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/provision.ts`,
    inheritEnv: true,
    env: { APP_KEY: appKey },
    timeoutMs: 110_000,
    async verify(_, root) {
      expect(await Bun.file(join(root, '.env')).exists()).toBe(false)
    },
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native Buddy incident provisioning')
  expect(stdout).not.toContain(appKey)
  expect(stderr).not.toContain(appKey)
}, 120_000)
