import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

for (const mode of ['healthy', 'owner-cancel'] as const) {
  test(`native production Worker ${mode} has no post-ACK error before its normal close marker`, async () => {
    const { code, stdout, stderr } = await runIsolatedBun({
      prefix: `drone-incident-access-execution-worker-lifecycle-${mode}-`,
      script: `${import.meta.dir}/../fixtures/public-safety-access/execution-worker-lifecycle.ts`,
      args: [mode],
      inheritEnv: true,
      timeoutMs: 90_000,
      logPrefixes: ['WORKER_LIFECYCLE '],
    })
    expect(code, `${stdout}\n${stderr}`).toBe(0)
    expect(stdout).toContain(`PASS native production Worker ${mode} drains without an error after genuine ACK`)
  }, 100_000)
}
