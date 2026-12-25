import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

for (const nativeRoutes of [false, true]) {
  for (const fixture of ['execution-http', 'execution-stream']) {
    test(`native ${fixture} nativeRoutes=${nativeRoutes}`, async () => {
      const { code, stdout, stderr } = await runIsolatedBun({
        prefix: 'drone-incident-access-execution-http-',
        script: `${import.meta.dir}/../fixtures/public-safety-access/${fixture}.ts`,
        inheritEnv: true,
        env: { INCIDENT_NATIVE_ROUTES: String(nativeRoutes) },
        timeoutMs: 115_000,
        logPrefixes: ['{"oracle":'],
      })
      expect(code, `${stdout}\n${stderr}`).toBe(0)
      expect(stdout).toContain(`PASS native execution ${fixture === 'execution-http' ? 'HTTP' : 'stream limits'} nativeRoutes=${nativeRoutes}`)
    }, 120_000)
  }
}
