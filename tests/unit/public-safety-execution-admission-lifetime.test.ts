import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

for (const mode of ['close-first', 'admit-first', 'ttl']) {
  test(`native execution admission lifetime ${mode}`, async () => {
    const { code, stdout, stderr } = await runIsolatedBun({
      prefix: 'drone-incident-access-execution-admission-lifetime-',
      script: `${import.meta.dir}/../fixtures/public-safety-access/execution-admission-lifetime.ts`,
      args: [mode],
      timeoutMs: 90_000,
      logPrefixes: ['ADMISSION_LIFETIME '],
    })
    expect(code, `${stdout}\n${stderr}`).toBe(0)
    expect(stdout).toContain(`PASS native execution admission lifetime ${mode}`)
  }, 100_000)
}
