import { expect } from 'bun:test'
import { runIsolatedBun } from './spawn-isolated'

export async function qualifyPurgeConnectionRetirement(): Promise<void> {
  for (const method of ['close', 'reset']) {
    const { code, stdout, stderr, timedOut } = await runIsolatedBun({
      prefix: 'drone-incident-access-purge-retirement-',
      script: `${import.meta.dir}/../fixtures/public-safety-access/purge-retirement.ts`,
      args: [method],
      inheritEnv: true,
      timeoutMs: 75_000,
    })
    expect(timedOut).toBe(false)
    expect(code, `${method}\n${stdout}\n${stderr}`).toBe(0)
    expect(stdout).toContain(`PASS actual C native ${method} after arm COMMIT refuses`)
  }
}
