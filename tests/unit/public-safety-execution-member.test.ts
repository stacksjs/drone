import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Actual production core, native personal-token/Gate/SQL authority and genuine producer.
for (const [phase, marker] of [
  ['credit', 'PASS native member ABA blocks genuine post-observer producer credit'],
  ['result', 'PASS native member ABA refuses canonical result before completed acceptance'],
  ['admit', 'PASS native member ABA refuses actual source admission guard with preserved CAS'],
] as const) {
  test(`native member ABA at ${phase} refuses original generation despite restored eligibility`, async () => {
    const { code, stdout, stderr } = await runIsolatedBun({
      prefix: `drone-incident-access-execution-member-${phase}-`,
      script: `${import.meta.dir}/../fixtures/public-safety-access/execution-member-${phase}.ts`,
      inheritEnv: true,
      timeoutMs: 90_000,
      logPrefixes: ['MEMBER_AUTHORITY '],
    })
    expect(code, `${stdout}\n${stderr}`).toBe(0)
    expect(stdout).toContain(marker)
  }, 100_000)
}
