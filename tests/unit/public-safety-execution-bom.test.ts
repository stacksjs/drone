import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

test('supplemental BOM-prefixed genuine result is refused without admission', async () => {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-execution-bom-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/execution-protocol-bom.ts`,
    inheritEnv: true,
    timeoutMs: 90_000,
    logPrefixes: ['EXECUTION_BOM '],
    stderrPrefixes: ['EXECUTION_PROTOCOL_WORKER_ERROR '],
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS supplemental BOM-prefixed genuine result is refused without admission')
}, 100_000)
