import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Internal application registration guards use real native Auth/Gates and disposable SQLite.
// This qualifies the sole writer, not execution routes, Worker lifecycle or browser admission.
test('native execution registration guard shares the sole mutation writer and deadlines', async () => {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-execution-registration-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/execution-registration.ts`,
    inheritEnv: true,
    timeoutMs: 90_000,
  })
  const boundaries = stderr.split('\n').filter(line => line.startsWith('REGISTRATION_COMMIT_BOUNDARY '))
  for (const boundary of boundaries) process.stdout.write(`${boundary}\n`)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(boundaries.length).toBe(4)
  expect(stdout).toContain('PASS native guarded source registration compatibility, authority, rollback and COMMIT deadlines')
}, 120_000)
