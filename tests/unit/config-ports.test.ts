import { describe, expect, it } from 'bun:test'
import { resolve } from 'node:path'
import envSchema from '../../config/env'
import { runBoundedProcess } from '../helpers/spawn-isolated'

const projectRoot = resolve(import.meta.dir, '../..')

describe('config/env and config/ports defaults', () => {
  it('assigns distinct default ports across all services when PORT* env vars are unset', async () => {
    const cleanEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      APP_ENV: 'test',
      NODE_ENV: 'test',
    }
    const probe = [
      'import ports from "./config/ports.ts"',
      'import saas from "./config/saas.ts"',
      'console.log(JSON.stringify({ ports, webhook: saas.webhook }))',
    ].join('\n')
    const result = await runBoundedProcess(process.execPath, ['--no-env-file', '-e', probe], {
      cwd: projectRoot,
      env: cleanEnv,
      timeoutMs: 30_000,
    })
    expect(result.timedOut).toBe(false)
    expect(result.code).toBe(0)
    const parsed = JSON.parse(result.stdout.trim()) as {
      ports: Record<string, number>
      webhook: { endpoint: string, secret: string }
    }
    expect(parsed.ports).toEqual({
      frontend: 3000,
      backend: 3001,
      admin: 3002,
      library: 3003,
      desktop: 3004,
      email: 3005,
      docs: 3006,
      inspect: 3007,
      api: 3008,
      systemTray: 3009,
      database: 3010,
    })
    const values = Object.values(parsed.ports)
    expect(new Set(values).size).toBe(values.length)
    expect(parsed.webhook).toEqual({ endpoint: '', secret: '' })
  })

  it('declares matching non-colliding schema defaults in config/env.ts', () => {
    const schemaRecord = envSchema as Record<string, { default?: unknown }>
    expect(schemaRecord.PORT?.default).toBe(3000)
    expect(schemaRecord.PORT_BACKEND?.default).toBe(3001)
    expect(schemaRecord.PORT_ADMIN?.default).toBe(3002)
    expect(schemaRecord.PORT_LIBRARY?.default).toBe(3003)
    expect(schemaRecord.PORT_DESKTOP?.default).toBe(3004)
    expect(schemaRecord.PORT_EMAIL?.default).toBe(3005)
    expect(schemaRecord.PORT_DOCS?.default).toBe(3006)
    expect(schemaRecord.PORT_INSPECT?.default).toBe(3007)
    expect(schemaRecord.PORT_API?.default).toBe(3008)
    expect(schemaRecord.PORT_SYSTEM_TRAY?.default).toBe(3009)
  })
})
