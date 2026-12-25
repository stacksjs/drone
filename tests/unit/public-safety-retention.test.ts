import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Public custody functions with real native Auth/Gates and isolated file SQLite; no deletion qualification.
test('native custody enrollment and human hold decisions bind current inventory and membership', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/retention.ts`,
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native custody enrollment and human hold lifecycle')
}, 180000)

test('native custody inventory and private history enforce roles retries expiry and revocation', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/retention-matrix.ts`,
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native custody inventory roles retries rollback races expiry revocation and durability')
}, 180000)

test('native custody migrations preserve existing records and require explicit enrollment', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-custody-upgrade-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/retention-migration.ts`,
    inheritEnv: true,
    timeoutMs: 150_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS archived B native APIs seed genuine pre-custody')
  expect(stdout).toContain('PASS actual pending migration ledger applied')
  expect(stdout).toContain('PASS fresh current custody upgrade preserves projections')
  expect(stdout).toContain('PASS native custody upgrade preserves old content without automatic enrollment')
}, 180000)
