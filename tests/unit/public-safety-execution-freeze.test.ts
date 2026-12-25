import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

for (const [phase, marker] of [
  ['credit', 'PASS native enrolled freeze blocks genuine post-observer producer credit'],
  ['result', 'PASS native enrolled freeze refuses canonical result before completed acceptance'],
  ['admit', 'PASS native enrolled freeze refuses actual source admission before checked execution guard'],
] as const) {
  test(`native enrolled freeze at ${phase} refuses execution with future retention`, async () => {
    const { code, stdout, stderr } = await runIsolatedBun({
      prefix: `drone-incident-access-execution-freeze-${phase}-`,
      script: `${import.meta.dir}/../fixtures/public-safety-access/execution-freeze-${phase}.ts`,
      timeoutMs: 90_000,
      logPrefixes: ['FREEZE_AUTHORITY ', 'FREEZE_ADMISSION_NATIVE_ORDER '],
    })
    expect(code, `${stdout}\n${stderr}`).toBe(0)
    expect(stdout).toContain(marker)
  }, 100_000)
}
