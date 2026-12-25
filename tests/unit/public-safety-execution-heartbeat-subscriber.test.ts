import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Actual native GET, genuine replay and separate parent stall; observer release is not SSE delivery.
test('native subscriber elapsed fence before timer tasks preserves owner completion and admission', async () => {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-execution-heartbeat-subscriber-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/execution-heartbeat-subscriber.ts`,
    inheritEnv: true,
    timeoutMs: 180_000,
    logPrefixes: ['SUBSCRIBER_HEARTBEAT '],
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native subscriber elapsed fence before timer tasks preserves owner completion and explicit admission')
}, 190_000)
