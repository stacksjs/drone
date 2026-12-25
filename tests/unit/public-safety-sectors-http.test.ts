import { expect, test } from 'bun:test'
import { loadavg } from 'node:os'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Real routes, tokens, Gates and disposable SQLite. No field search or operator is qualified here.
for (const nativeRoutes of [false, true]) {
  test(`signed-in sector responsibility over HTTP with nativeRoutes=${nativeRoutes}`, async () => {
    const started = performance.now()
    const { code, stdout, stderr, timedOut } = await runIsolatedBun({
      prefix: 'drone-incident-access-',
      script: `${import.meta.dir}/../fixtures/public-safety-access/sectors-http.ts`,
      inheritEnv: true,
      env: { INCIDENT_NATIVE_ROUTES: String(nativeRoutes) },
      timeoutMs: 55_000,
    })
    expect(code, `timedOut=${timedOut}, elapsedMs=${Math.round(performance.now() - started)}, hostLoad=${loadavg().join(',')}\n${stdout}\n${stderr}`).toBe(0)
    expect(stdout).toContain('PASS native sector responsibility')
  }, 60_000)
}
