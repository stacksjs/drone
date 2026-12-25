import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

for (const focus of ['semantic', 'source-config', 'offer-protocol', 'terminal-protocol', 'byte-guard', 'terminal-null-step', 'incident-retention']) {
  test(`native handover ${focus} qualification`, async () => {
    const fixture = focus === 'incident-retention' ? 'handover-offer-retention.ts' : 'handover-negatives.ts'
    const { code, stdout, stderr } = await runIsolatedBun({
      prefix: 'drone-incident-access-',
      script: `${import.meta.dir}/../fixtures/public-safety-access/${fixture}`,
      inheritEnv: true,
      env: { HANDOVER_NEGATIVE_CASE: focus },
      timeoutMs: 165_000,
    })
    expect(code, `${stdout}\n${stderr}`).toBe(0)
    expect(stdout).toContain('PASS ')
  }, 180_000)
}
