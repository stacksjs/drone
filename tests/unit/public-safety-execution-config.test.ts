import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

for (const [phase, marker] of [
  ['credit', 'PASS native full configuration blocks genuine post-observer producer credit'],
  ['result', 'PASS native full configuration refuses canonical result before completed acceptance'],
  ['admit', 'PASS native full configuration refuses actual source admission before checked execution guard'],
] as const) {
  test(`native full configuration at ${phase} refuses original scope with preserved CAS`, async () => {
    const { code, stdout, stderr } = await runIsolatedBun({
      prefix: `drone-incident-access-execution-config-${phase}-`,
      script: `${import.meta.dir}/../fixtures/public-safety-access/execution-config-${phase}.ts`,
      timeoutMs: 90_000,
      logPrefixes: ['CONFIG_AUTHORITY ', 'CONFIG_ADMISSION_NATIVE_ORDER '],
    })
    expect(code, `${stdout}\n${stderr}`).toBe(0)
    expect(stdout).toContain(marker)
  }, 100_000)
}
