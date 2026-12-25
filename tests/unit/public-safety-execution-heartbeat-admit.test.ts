import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Actual source/native SQL with a separate parent stall, no exact validator CPU or HTTP claim.
test('native subscriber elapsed fence before next timer task preserves actual admission COMMIT', async () => {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-execution-heartbeat-admit-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/execution-heartbeat-admit.ts`,
    inheritEnv: true,
    timeoutMs: 180_000,
    logPrefixes: ['ADMISSION_HEARTBEAT ', 'ADMISSION_OVERLAP_OUTCOME '],
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native subscriber elapsed fence before next timer task preserves single actual admission COMMIT')
}, 190_000)
