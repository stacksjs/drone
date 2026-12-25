import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Real native current retention policy, not natural elapsed original deadlines.
for (const phase of ['credit', 'result', 'admit'] as const) {
  test(`native SQL retention expiry refuses ${phase} execution`, async () => {
    const { code, stdout, stderr } = await runIsolatedBun({
      prefix: `drone-incident-access-execution-expiry-${phase}-`,
      script: `${import.meta.dir}/../fixtures/public-safety-access/execution-sql-expiry.ts`,
      args: [phase],
      inheritEnv: true,
      timeoutMs: 90_000,
      logPrefixes: ['SQL_EXPIRY ', 'SQL_EXPIRY_ADMISSION '],
    })
    expect(code, `${stdout}\n${stderr}`).toBe(0)
    expect(stdout).toContain(`PASS native SQL retention expiry refuses ${phase} execution`)
  }, 100_000)
}
