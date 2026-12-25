import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Real loopback routes catch middleware, CSRF, body ownership, native identity and JSON wire regressions.
// Disposable file SQLite does not qualify production providers, physical operations or binary purge.
for (const nativeRoutes of [false, true]) {
  test(`native incident HTTP lifecycle with nativeRoutes=${nativeRoutes}`, async () => {
    const { code, stdout, stderr } = await runIsolatedBun({
      prefix: 'drone-incident-access-',
      script: `${import.meta.dir}/../fixtures/public-safety-access/http.ts`,
      inheritEnv: true,
      env: { INCIDENT_NATIVE_ROUTES: String(nativeRoutes) },
      timeoutMs: 55_000,
    })
    expect(code, `${stdout}\n${stderr}`).toBe(0)
    expect(stdout).toContain(`PASS native incident HTTP lifecycle nativeRoutes=${nativeRoutes}`)
  }, 60_000)
}
