import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Explicit disposable SQL row-incarnation adversary, genuine native authority and Worker.
// This does not establish a public token reissue/revival API or physical/runtime limits.
for (const [phase, marker] of [
  ['credit', 'PASS native token row incarnation refuses post-observer execution credit'],
  ['result', 'PASS native token row incarnation refuses canonical execution result'],
  ['admit', 'PASS native token row incarnation refuses actual source admission binding guard'],
] as const) {
  test(`native token row incarnation refuses execution ${phase}`, async () => {
    const { code, stdout, stderr } = await runIsolatedBun({
      prefix: `drone-incident-access-execution-token-row-${phase}-`,
      script: `${import.meta.dir}/../fixtures/public-safety-access/execution-token-row-${phase}.ts`,
      inheritEnv: true,
      timeoutMs: 90_000,
      logPrefixes: ['TOKEN_ROW '],
    })
    expect(code, `${stdout}\n${stderr}`).toBe(0)
    expect(stdout).toContain(marker)
  }, 100_000)
}
