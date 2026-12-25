import { expect, test } from 'bun:test'
import { publicSafetyScenarios } from '../../resources/functions/drone/public-safety/runtime-types'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Separate real production-controller cases, native Auth/Gates/SQLite and actual Worker.
// No helper substitute, shortened requested duration, raised budget, HTTP or OS-join claim.
for (const scenario of publicSafetyScenarios) {
  for (const seconds of [100, 120] as const) {
    test(`native production ${scenario} ${seconds} completes and explicitly admits with unchanged authority budgets`, async () => {
      const { code, stdout, stderr } = await runIsolatedBun({
        prefix: `drone-incident-access-execution-production-${scenario}-${seconds}-`,
        script: `${import.meta.dir}/../fixtures/public-safety-access/execution-production-smoke.ts`,
        args: [String(seconds), scenario],
        inheritEnv: true,
        timeoutMs: 180_000,
        logPrefixes: ['EXECUTION_SMOKE '],
      })
      expect(code, `${stdout}\n${stderr}`).toBe(0)
      expect(stdout).toContain(`PASS native production ${scenario} ${seconds} actual completion and explicit admission`)
    }, 190_000)
  }
}
