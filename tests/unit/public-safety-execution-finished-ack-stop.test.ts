import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

test('native accepted finished ACK and successful close cannot quarantine completed owned work', async () => {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-execution-finished-ack-stop-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/execution-finished-ack-stop.ts`,
    timeoutMs: 90_000,
    logPrefixes: ['FINISHED_ACK_STOP '],
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native accepted finished ACK survives concurrent successful owner close without quarantine')
}, 100_000)
