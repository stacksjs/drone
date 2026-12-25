import { expect, test } from 'bun:test'
import { loadavg } from 'node:os'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Real loopback routes catch middleware, CSRF, body ownership, native identity and JSON wire regressions.
// Disposable file SQLite does not qualify production providers, physical operations or binary purge.
for (const nativeRoutes of [false, true]) {
  for (const scenario of ['lifecycle', 'deadline']) {
    test(`native managed dataset HTTP ${scenario} with nativeRoutes=${nativeRoutes}`, async () => {
      const started = performance.now()
      const { code, stdout, stderr, timedOut } = await runIsolatedBun({
        prefix: 'drone-incident-access-',
        script: `${import.meta.dir}/../fixtures/public-safety-access/managed-http.ts`,
        inheritEnv: true,
        env: {
          INCIDENT_NATIVE_ROUTES: String(nativeRoutes),
          INCIDENT_MANAGED_DEADLINE_ONLY: String(scenario === 'deadline'),
        },
        timeoutMs: 55_000,
      })
      expect(code, `timedOut=${timedOut}, elapsedMs=${Math.round(performance.now() - started)}, hostLoad=${loadavg().join(',')}\n${stdout}\n${stderr}`).toBe(0)
      expect(stdout).toContain(`PASS native managed dataset HTTP nativeRoutes=${nativeRoutes} scenario=${scenario}`)
    }, 60_000)
  }
}
