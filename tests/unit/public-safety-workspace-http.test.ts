import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Real native loopback routes catch request context, Auth/Gates, SQL and final release.
// They do not establish production identity-provider or physical evidence.
for (const nativeRoutes of [false, true]) {
  for (const fixture of ['workspace-http', 'workspace-stream-limits']) {
    test(`native ${fixture} nativeRoutes=${nativeRoutes}`, async () => {
      const { code, stdout, stderr } = await runIsolatedBun({
        prefix: 'drone-incident-access-',
        script: `${import.meta.dir}/../fixtures/public-safety-access/${fixture}.ts`,
        inheritEnv: true,
        env: { INCIDENT_NATIVE_ROUTES: String(nativeRoutes) },
        timeoutMs: 55_000,
      })
      expect(code, `${stdout}\n${stderr}`).toBe(0)
      expect(stdout).toContain(`PASS native workspace ${fixture === 'workspace-http' ? 'HTTP' : 'stream limits'} nativeRoutes=${nativeRoutes}`)
    }, 60_000)
  }
}
