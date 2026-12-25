import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Supplemental delivery faults around the actual production file Worker and
// controller, native personal tokens/Gates and disposable SQLite. These do not
// establish natural production corruption/oversize or physical/OS guarantees.
for (const [stage, modes] of [
  ['event', ['descriptor', 'extra-field', 'sequence', 'duplicate']],
  ['result', ['oversize', 'shared', 'invalid-utf8', 'noncanonical', 'premature-ack', 'late']],
] as const) {
  for (const mode of modes) {
    test(`supplemental execution ${stage} protocol refuses ${mode} without durable admission`, async () => {
      const { code, stdout, stderr } = await runIsolatedBun({
        prefix: `drone-incident-access-execution-protocol-${mode}-`,
        script: `${import.meta.dir}/../fixtures/public-safety-access/execution-protocol-${stage}.ts`,
        args: [mode],
        inheritEnv: true,
        timeoutMs: 90_000,
        logPrefixes: ['EXECUTION_PROTOCOL '],
        // Retain the exact owned Worker error diagnostic even when assertions pass.
        stderrPrefixes: ['EXECUTION_PROTOCOL_WORKER_ERROR '],
      })
      expect(code, `${stdout}\n${stderr}`).toBe(0)
      expect(stdout).toContain(`PASS supplemental execution protocol ${mode}`)
    }, 100_000)
  }
}
