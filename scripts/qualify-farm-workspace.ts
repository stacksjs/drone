import type { SpawnSyncReturns } from 'node:child_process'
import { partnerBrowserTimeoutMs } from './partner-browser-budget'
import { checkFarmExit } from './farm-command-result'
import { reapProcessGroup } from './reap-process'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { runDetachedCommand, runSpawnSync as spawnSync, waitForClose } from './lib/bounded-spawn'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { farmAsset, farmIcon, farmPages, participantPages } from '../resources/functions/drone/agriculture/workspace'

async function withWorkspace<T>(binary: string, role: 'participant' | 'observer' | 'demo', check: (url: string) => Promise<T>) {
  const directory = mkdtempSync(join(tmpdir(), 'farm-web-'))
  const child = spawn(resolve(binary), ['farming:workspace', ...(role === 'participant' ? [] : ['--' + role])], {
    cwd: directory, stdio: ['ignore', 'pipe', 'inherit'], env: { HOME: directory }, detached: true,
  })
  const closed = waitForClose(child)
  const timeout = setTimeout(() => reapProcessGroup(child, 'SIGKILL'), 240000)
  let failed = false
  const rl = createInterface({ input: child.stdout })
  try {
    const lines = rl[Symbol.asyncIterator]()
    const url = (await lines.next()).value
    assert(url)
    assert.match(url, role === 'demo' ? /^http:\/\/127\.0\.0\.1:\d+\/demo$/ : role === 'observer' ? /^http:\/\/127\.0\.0\.1:\d+\/trial$/ : /^http:\/\/127\.0\.0\.1:\d+\/$/)
    return await check(url)
  }
  catch (error) {
    failed = true
    throw error
  }
  finally {
    rl.close()
    clearTimeout(timeout)
    reapProcessGroup(child, 'SIGTERM')
    const killTimer = setTimeout(() => reapProcessGroup(child, 'SIGKILL'), 5000)
    try {
      const [code] = await closed
      if (!failed) assert.equal(code, 0)
    }
    finally {
      clearTimeout(killTimer)
      reapProcessGroup(child, 'SIGKILL')
      rmSync(directory, { recursive: true, force: true })
    }
  }
}

export async function qualifyFarmWorkspace(binary: string, browserArgs?: string[], participantBinary?: string) {
  if (participantBinary) {
    for (const args of [['farming:workspace', '--observer'], ['farming:workspace', '--demo'], ['farming:trial'], ['farming:practice'], ['--help']]) {
      const refused: SpawnSyncReturns<string> = spawnSync(resolve(participantBinary), args, { encoding: 'utf8', timeout: 5000 })
      assert.equal(refused.status, 1)
      assert.equal(refused.stdout, '')
      assert.match(refused.stderr, /without options/)
    }
  }
  const fetchLocal = (input: string | URL, init?: RequestInit) => fetch(input, { ...init, signal: AbortSignal.timeout(10_000) })
  await withWorkspace(binary, 'demo', async (demo) => {
    const html = await fetchLocal(demo).then(r => r.text())
    assert(html.includes('Farm tour'))
    for (const page of ['', ...participantPages, 'trial'])
      assert.equal((await fetchLocal(new URL('/' + page, demo))).status, 404)
    if (browserArgs) {
      const start = performance.now()
      const res = await runDetachedCommand(process.execPath, ['scripts/qualify-partner-demo.ts', demo], { timeoutMs: partnerBrowserTimeoutMs })
      checkFarmExit('browser', 'farm:partner-demo', 0, {
        status: res.exitCode,
        signal: res.signal,
        stdout: null,
        stderr: null,
        error: res.timedOut ? Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }) : undefined,
      }, performance.now() - start)
    }
  })
  return withWorkspace(participantBinary ?? binary, 'participant', url => withWorkspace(binary, 'observer', async (observerUrl) => {
    assert.notEqual(new URL(url).origin, new URL(observerUrl).origin)
    const participant = new Set<string>([farmIcon])
    const cards = new Set<string>([farmIcon])
    const home = await fetchLocal(url).then(response => response.text())
    assert(home.includes('Farm workspace'))
    for (const base of [url, observerUrl]) assert.equal((await fetchLocal(new URL('/demo', base))).status, 404)
    for (const page of ['', ...participantPages, 'trial']) {
      const privatePage = page === 'trial'
      if (page && !privatePage) assert(home.includes('href="/' + page + '"'))
      const response: Response = await fetchLocal(privatePage ? observerUrl : url + page)
      assert.equal(response.status, 200)
      assert.match(response.headers.get('content-type') ?? '', /^text\/html/)
      const html = await response.text()
      assert.doesNotMatch(html, /WeedsGalore|maize-reveal|amongMajorityGreen/)
      assert.equal((await fetchLocal(privatePage ? url + page : new URL('/' + page, observerUrl))).status, 404)
      if (!privatePage) assert.doesNotMatch(html, /href="\/(trial|demo)"|North is unseen|grower-ground-v1|Farm tour/)
      const assets = privatePage ? cards : participant
      assert(html.includes('Farm workspace') && !html.includes('Main navigation'))
      for (const [, asset] of html.matchAll(/(?:href|src)="(\/_stx\/[^"]+)"/g)) {
        assert(asset && farmAsset.test(asset))
        assets.add(asset)
      }
    }
    for (const [base, assets, other, shared] of [[url, participant, observerUrl, cards], [observerUrl, cards, url, participant]] as const) {
      for (const asset of assets) {
        const response: Response = await fetchLocal(new URL(asset, base))
        assert.equal(response.status, 200)
        const content = await response.text()
        assert(content.length > 0)
        assert.doesNotMatch(content, /WeedsGalore|maize-reveal|amongMajorityGreen/)
        if (!shared.has(asset)) assert.equal((await fetchLocal(new URL(asset, other))).status, 404)
      }
    }
    const assets = new Set([...participant, ...cards])
    assert([...assets].some(asset => asset.endsWith('.css')))
    assert([...assets].some(asset => asset.startsWith('/_stx/runtime.')))
    assert.equal((await fetchLocal(url, { method: 'POST', body: 'test' })).status, 405)
    assert.equal((await fetchLocal(url, { headers: { origin: 'https://example.org' } })).status, 403)
    for (const path of ['build.json', 'examples/farming-plan.json', 'api', 'incidents', 'ground?file=example'])
      assert.equal((await fetchLocal(url + path)).status, 404)
    if (browserArgs) {
      const start = performance.now()
      const res = await runDetachedCommand(process.execPath, ['scripts/qualify-farm-browser.ts', url, ...browserArgs], {
        env: { ...process.env, DRONE_TEST_PACKAGED_UI: '1', DRONE_TEST_OBSERVER_URL: observerUrl },
        timeoutMs: 210000,
      })
      checkFarmExit('browser', 'farm:workspace', 0, {
        status: res.exitCode,
        signal: res.signal,
        stdout: null,
        stderr: null,
        error: res.timedOut ? Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }) : undefined,
      }, performance.now() - start)
    }
    return { pages: farmPages.length + 1, assets: assets.size, loopback: true, observerSeparate: true }
  }))
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const split = args[0] === '--participant'
  const extra = split ? args.slice(1) : args
  if (extra.some(arg => arg.startsWith('--'))) throw new Error(`Unknown option in qualify-farm-workspace.ts: ${extra.join(' ')}`)
  console.log(await qualifyFarmWorkspace('storage/runtime-build/cli/drone', extra,
    split ? 'storage/runtime-build/cli/farm-participant' : undefined))
}
