import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { farmAsset, farmIcon, farmPages } from '../resources/functions/drone/agriculture/workspace'

export async function qualifyFarmWorkspace(binary: string, browserArgs?: string[]) {
  const directory = mkdtempSync(join(tmpdir(), 'farm-web-'))
  const child = spawn(resolve(binary), ['farming:workspace'], {
    cwd: directory, stdio: ['ignore', 'pipe', 'inherit'], env: { HOME: directory },
  })
  const closed = once(child, 'close')
  const timeout = setTimeout(() => child.kill('SIGKILL'), 240000)
  try {
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    const url = (await lines.next()).value
    assert(url)
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/)
    const assets = new Set([farmIcon])
    const home = await fetch(url).then(response => response.text())
    assert(home.includes('Farm workspace'))
    for (const page of ['', ...farmPages]) {
      if (page) assert(home.includes('href="/' + page + '"'))
      const response: Response = await fetch(url + page)
      assert.equal(response.status, 200)
      assert.match(response.headers.get('content-type') ?? '', /^text\/html/)
      const html = await response.text()
      assert(html.includes('Farm workspace') && !html.includes('Main navigation'))
      for (const [, asset] of html.matchAll(/(?:href|src)="(\/_stx\/[^"]+)"/g)) {
        assert(asset && farmAsset.test(asset))
        assets.add(asset)
      }
    }
    for (const asset of assets) {
      const response: Response = await fetch(new URL(asset, url))
      assert.equal(response.status, 200)
      assert((await response.arrayBuffer()).byteLength > 0)
    }
    assert([...assets].some(asset => asset.endsWith('.css')))
    assert([...assets].some(asset => asset.startsWith('/_stx/runtime.')))
    assert.equal((await fetch(url, { method: 'POST', body: 'test' })).status, 405)
    assert.equal((await fetch(url, { headers: { origin: 'https://example.org' } })).status, 403)
    for (const path of ['build.json', 'examples/farming-plan.json', 'api', 'incidents', 'ground?file=example'])
      assert.equal((await fetch(url + path)).status, 404)
    if (browserArgs) {
      const result = spawnSync(process.execPath, ['scripts/qualify-farm-browser.ts', url, ...browserArgs], {
        stdio: 'inherit', env: { ...process.env, DRONE_TEST_PACKAGED_UI: '1' }, timeout: 210000,
      })
      assert.equal(result.status, 0)
    }
    return { pages: farmPages.length + 1, assets: assets.size, loopback: true }
  }
  finally {
    child.kill('SIGTERM')
    try { assert.equal((await closed)[0], 0) }
    finally {
      clearTimeout(timeout)
      rmSync(directory, { recursive: true, force: true })
    }
  }
}

if (import.meta.main) console.log(await qualifyFarmWorkspace('storage/runtime-build/cli/drone', process.argv.slice(2)))
