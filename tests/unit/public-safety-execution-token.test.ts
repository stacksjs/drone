import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Actual production core, native personal-token/Gate/SQL authority and genuine producer.
for (const [phase, marker] of [
  ['result', 'PASS native original token revocation refuses canonical result before completed acceptance'],
  ['admit', 'PASS native original token revocation refuses actual source mutation before binding guard'],
] as const) {
  test(`native original token revocation at ${phase} refuses current authority before binding guard`, async () => {
    const { code, stdout, stderr } = await runIsolatedBun({
      prefix: `drone-incident-access-execution-token-${phase}-`,
      script: `${import.meta.dir}/../fixtures/public-safety-access/execution-token-${phase}.ts`,
      inheritEnv: true,
      timeoutMs: 90_000,
      logPrefixes: ['TOKEN_AUTHORITY ', 'TOKEN_ADMISSION_NATIVE_ORDER '],
    })
    expect(code, `${stdout}\n${stderr}`).toBe(0)
    expect(stdout).toContain(marker)
  }, 100_000)
}
