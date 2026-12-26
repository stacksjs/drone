import { describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type CdpPage,
  dispatchClickAt,
  dispatchTapAt,
  offeredFile,
  setDownloadDirectory,
  setField,
  setFileInputFiles,
  setOffline,
  setVirtualFiles,
  visibleText,
} from '../../scripts/lib/cdp-browser'
import { runBoundedProcess } from '../helpers/spawn-isolated'

interface FakeCdp {
  cdp: CdpPage
  sent: Array<{ method: string, params: unknown }>
  evaluated: string[]
}

function createFakeCdp(overrides: {
  send?: (method: string, params?: Record<string, unknown>) => Promise<unknown>
  evaluate?: (expression: string) => Promise<unknown>
} = {}): FakeCdp {
  const sent: Array<{ method: string, params: unknown }> = []
  const evaluated: string[] = []
  const cdp = {
    errors: [],
    async send(method: string, params?: Record<string, unknown>) {
      sent.push({ method, params })
      if (overrides.send) return overrides.send(method, params)
      return {}
    },
    async evaluate<T>(expression: string): Promise<T> {
      evaluated.push(expression)
      if (overrides.evaluate) return await overrides.evaluate(expression) as T
      return null as T
    },
  } as unknown as CdpPage
  return { cdp, sent, evaluated }
}

describe('scripts/lib/cdp-browser helpers', () => {
  test('setOffline, setDownloadDirectory, dispatchClickAt, dispatchTapAt send expected CDP commands', async () => {
    const fake = createFakeCdp()
    await setOffline(fake.cdp, true)
    await setOffline(fake.cdp, false)
    await setDownloadDirectory(fake.cdp, '/tmp/downloads')
    await setDownloadDirectory(fake.cdp, null)
    await dispatchClickAt(fake.cdp, 12, 34)
    await dispatchTapAt(fake.cdp, 56, 78)

    expect(fake.sent.map(item => item.method)).toEqual([
      'Network.enable',
      'Network.emulateNetworkConditions',
      'Network.emulateNetworkConditions',
      'Browser.setDownloadBehavior',
      'Browser.setDownloadBehavior',
      'Input.dispatchMouseEvent',
      'Input.dispatchMouseEvent',
      'Input.dispatchTouchEvent',
      'Input.dispatchTouchEvent',
    ])
    expect(fake.sent[1]!.params).toMatchObject({ offline: true })
    expect(fake.sent[2]!.params).toMatchObject({ offline: false })
    expect(fake.sent[3]!.params).toEqual({ behavior: 'allow', downloadPath: '/tmp/downloads' })
    expect(fake.sent[4]!.params).toEqual({ behavior: 'default' })
  })

  test('setField and setVirtualFiles guard missing DOM targets and validate inputs', async () => {
    const missingField = createFakeCdp({
      async evaluate(expression) {
        expect(expression).toContain('if (!field) throw new Error')
        throw new Error('Field not found: #missing')
      },
    })
    await expect(setField(missingField.cdp, '#missing', 'abc')).rejects.toThrow('Field not found: #missing')

    const virtual = createFakeCdp({
      async evaluate(expression) {
        expect(expression).toContain('if (!input) throw new Error')
        expect(expression).toContain('DataTransfer')
        expect(expression).toContain('plan.csv')
        return undefined
      },
    })
    await setVirtualFiles(virtual.cdp, '#files', [{ name: 'plan.csv', content: 'a,b\n1,2\n' }], { requireEnabled: true })
    expect(virtual.evaluated).toHaveLength(1)
  })

  test('setFileInputFiles rejects missing or zero nodeId before calling DOM.setFileInputFiles', async () => {
    const missing = createFakeCdp({
      async send(method) {
        if (method === 'DOM.getDocument') return { root: { nodeId: 1 } }
        if (method === 'DOM.querySelector') return { nodeId: 0 }
        return {}
      },
    })
    await expect(setFileInputFiles(missing.cdp, '#absent', ['/tmp/a.txt'])).rejects.toThrow('File input not found: #absent')
    expect(missing.sent.some(call => call.method === 'DOM.setFileInputFiles')).toBe(false)

    const found = createFakeCdp({
      async send(method) {
        if (method === 'DOM.getDocument') return { root: { nodeId: 1 } }
        if (method === 'DOM.querySelector') return { nodeId: 42 }
        return {}
      },
    })
    await setFileInputFiles(found.cdp, '#present', ['/tmp/a.txt'])
    expect(found.sent.at(-1)).toEqual({ method: 'DOM.setFileInputFiles', params: { nodeId: 42, files: ['/tmp/a.txt'] } })
  })

  test('visibleText and offeredFile propagate values and reject empty blobs', async () => {
    const fake = createFakeCdp({
      async evaluate(expression) {
        if (expression.includes('textContent')) return 'Ready'
        return [65, 66, 67]
      },
    })
    expect(await visibleText(fake.cdp, '#status')).toBe('Ready')
    expect((await offeredFile(fake.cdp)).toString('utf8')).toBe('ABC')

    const empty = createFakeCdp({ async evaluate() { return [] } })
    await expect(offeredFile(empty.cdp)).rejects.toThrow()
  })
})

describe('scripts/ci/verify-cli-outputs.ts verifier commands', () => {
  test('patrol-replay and patrol-simulate accept valid payloads and reject mismatches', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verify-cli-outputs-'))
    try {
      const validReplay = JSON.stringify({
        verified: true,
        comparison: 'exact-compact-summary-json',
        authentication: 'unsigned-consistency',
        runtimeStateRestored: false,
        fullTraceVerified: false,
        physicalFlightEnabled: false,
        summary: { status: 'completed', flights: [{ id: 1 }, { id: 2 }] },
      })
      const okReplay = await runBoundedProcess(
        process.execPath,
        ['scripts/ci/verify-cli-outputs.ts', 'patrol-replay', 'completed', '2'],
        { stdin: validReplay, timeoutMs: 15_000 },
      )
      expect(okReplay.timedOut).toBe(false)
      expect(okReplay.code, okReplay.stderr).toBe(0)

      const badReplay = await runBoundedProcess(
        process.execPath,
        ['scripts/ci/verify-cli-outputs.ts', 'patrol-replay', 'completed', '2'],
        { stdin: JSON.stringify({ verified: false, summary: { status: 'completed', flights: [] } }), timeoutMs: 15_000 },
      )
      expect(badReplay.timedOut).toBe(false)
      expect(badReplay.code).not.toBe(0)

      const summaryPath = join(root, 'summary.json')
      const summaryText = JSON.stringify({ status: 'completed', physicalFlightEnabled: false, flights: [{ id: 1 }] })
      await writeFile(summaryPath, summaryText)
      const okSim = await runBoundedProcess(
        process.execPath,
        ['scripts/ci/verify-cli-outputs.ts', 'patrol-simulate', summaryPath, 'completed', '1'],
        { stdin: summaryText, timeoutMs: 15_000 },
      )
      expect(okSim.code, okSim.stderr).toBe(0)

      const unknownCmd = await runBoundedProcess(
        process.execPath,
        ['scripts/ci/verify-cli-outputs.ts', 'unknown-subcommand'],
        { timeoutMs: 15_000 },
      )
      expect(unknownCmd.code).not.toBe(0)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 30_000)
})
