import { expect, test } from 'bun:test'
import { loadavg } from 'node:os'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Real loopback routes catch middleware, CSRF, body ownership, native identity and JSON wire regressions.
// Actual Job progress qualifies wire behavior; controlled Linux process/mount visibility needs its separate suite.
for (const nativeRoutes of [false, true]) {
  test(`native accepted purge HTTP with nativeRoutes=${nativeRoutes}`, async () => {
    const started = Date.now()
    const { code, stdout, stderr, timedOut } = await runIsolatedBun({
      prefix: 'drone-incident-access-',
      script: `${import.meta.dir}/../fixtures/public-safety-access/purge-http.ts`,
      inheritEnv: true,
      env: { INCIDENT_NATIVE_ROUTES: String(nativeRoutes) },
      timeoutMs: 85_000,
      logPrefixes: ['PASS actual ', 'PASS reconstructed '],
    })
    expect(code, `timedOut=${timedOut}, elapsedMs=${Date.now() - started}, hostLoad=${loadavg().join(',')}\n${stdout}\n${stderr}`).toBe(0)
    expect(stdout).toContain(`PASS native accepted purge HTTP nativeRoutes=${nativeRoutes}`)
  }, 90000)
}
