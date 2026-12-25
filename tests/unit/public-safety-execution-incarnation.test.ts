import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Three fresh actual native children, sequential default Bun tests, not a broad matrix.
for (const [phase, marker] of [
  ['credit', 'PASS native incident incarnation blocks genuine post-observer producer credit'],
  ['result', 'PASS native incident incarnation refuses canonical result before completed acceptance'],
  ['admit', 'PASS native incident incarnation refuses actual source admission with preserved CAS'],
] as const) {
  test(`native incident incarnation at ${phase} refuses original scope despite current eligibility`, async () => {
    const { code, stdout, stderr } = await runIsolatedBun({
      prefix: `drone-incident-access-execution-incarnation-${phase}-`,
      script: `${import.meta.dir}/../fixtures/public-safety-access/execution-incarnation-${phase}.ts`,
      inheritEnv: true,
      timeoutMs: 90_000,
      logPrefixes: ['INCARNATION_AUTHORITY ', 'INCARNATION_ADMISSION_NATIVE_ORDER '],
    })
    expect(code, `${stdout}\n${stderr}`).toBe(0)
    expect(stdout).toContain(marker)
  }, 100_000)
}
