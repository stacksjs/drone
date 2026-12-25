import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Native query-logger persistence and error logging are the privacy seam, not a config flag.
test('private incident material is excluded from native successful and failed query diagnostics', async () => {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/query-privacy.ts`,
    inheritEnv: true,
    env: {
      DB_QUERY_LOGGING_ENABLED: 'true',
      DB_QUERY_LOGGING_CAPTURE_BINDINGS: 'true',
    },
    timeoutMs: 55_000,
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native private query diagnostics excluded while public bound diagnostics persist')
  expect(stdout + stderr).not.toContain('Private diagnostic ')
  expect(stderr).toContain('Query failed:')
  expect(stderr).toContain('diagnostic_public_probe')
}, 60_000)
