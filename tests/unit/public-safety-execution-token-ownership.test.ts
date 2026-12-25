import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Actual native token issuance/Auth/Gates/SQLite and the production file Worker.
// These are public non-adoption cases, not credit/result mutation races.
for (const mode of ['reserved', 'completed', 'admission'] as const) {
  test(`genuine same-account token cannot adopt ${mode} execution`, async () => {
    const { code, stdout, stderr } = await runIsolatedBun({
      prefix: `drone-incident-access-execution-token-ownership-${mode}-`,
      script: `${import.meta.dir}/../fixtures/public-safety-access/execution-token-ownership.ts`,
      args: [mode],
      inheritEnv: true,
      timeoutMs: 90_000,
      logPrefixes: ['TOKEN_OWNERSHIP '],
    })
    expect(code, `${stdout}\n${stderr}`).toBe(0)
    expect(stdout).toContain(`PASS genuine same-account token cannot adopt ${mode} execution`)
  }, 100_000)
}
