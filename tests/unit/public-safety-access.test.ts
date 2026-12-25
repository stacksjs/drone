import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Real native models and authenticated service requests in a disposable SQLite subprocess.
// This does not qualify a physical operation, production identity provider or binary retention purge.
test('native incident accounts preserve password security and generated schema constraints', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/models.ts`,
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native incident schema and account security')
}, 180000)

test('native token principals create, read and atomically coordinate incident membership', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/service.ts`,
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native incident creation, membership, audit and policy')
  expect(stdout).toContain('PASS native revocation, retention, CAS, rollback, pagination and durability')
  expect(stdout).toContain('PASS native revocation after successful Gate preflight refuses mutation without version or audit changes')
}, 180000)

test('valid native non-user personal and delegated credentials cannot access incidents', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/credentials.ts`,
    inheritEnv: true,
    timeoutMs: 55_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS valid native non-user personal and delegated credentials cannot access incidents')
}, 60000)

test('access, evidence, review, privacy and retention apply to every incident purpose', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-purposes-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/purposes.ts`,
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS access evidence review privacy and retention apply to every incident purpose')
}, 180000)
