import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Controlled native Gate, genuine replay and separately measured synchronous parent stall.
// This does not claim normal-host timing, HTTP delivery, hard interruption or OS join.
test('native owner heartbeat elapsed fence precedes timer tasks after genuine replay', async () => {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-execution-heartbeat-owner-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/execution-heartbeat-owner.ts`,
    inheritEnv: true,
    timeoutMs: 180_000,
    logPrefixes: ['OWNER_HEARTBEAT '],
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native owner heartbeat elapsed fence precedes timer tasks after genuine replay and controlled parent stall')
}, 190_000)
