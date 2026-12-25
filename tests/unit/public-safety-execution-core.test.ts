import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Genuine native application core with personal tokens/Gates/disposable SQLite and actual Worker.
// This does not qualify HTTP/browser receipt, deployment, hard resource limits or OS thread join.
test('native execution preserves original owner, genuine progress, stop and explicit admission', async () => {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-execution-core-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/execution-core.ts`,
    inheritEnv: true,
    timeoutMs: 120_000,
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native execution owner-bound lifecycle and explicit admission')
}, 150_000)
