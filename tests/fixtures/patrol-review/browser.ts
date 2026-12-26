import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runDetachedCommand } from '../../../scripts/lib/bounded-spawn'
import { intent, openNativeFixture } from './http-fixture'

const fixture = await openNativeFixture()
try {
  const { userId, token } = await fixture.owner()
  const readOnly = await fixture.tokens.createToken(userId, 'browser reader', ['patrol:read'], { withRefreshToken: false })
  assert.equal((await fixture.call('POST', '/api/patrol/reviews', token.plainTextToken, { ...intent, scheduleKey: 'waiting' })).status, 201)
  const { renderTemplate } = await import('@stacksjs/stx')
  const html = await renderTemplate(join(fixture.source, 'resources/views/patrols.stx'), { injectCSS: true, options: { root: join(fixture.source, 'resources'), componentsDir: join(fixture.source, 'resources/components'), layoutsDir: join(fixture.source, 'resources/views/layouts'), partialsDir: join(fixture.source, 'resources/partials'), composablesDir: join(fixture.root, 'empty-composables') } } as Parameters<typeof renderTemplate>[1])
  assert(!html.includes('<PatrolReviewWorkspace'), 'The native component must compile')
  const control = randomUUID()
  let loseNext = false
  // This front serves the page and forwards the API, so one saved answer can be cut off.
  const front = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === '/patrols') return new Response(html, { headers: { 'content-type': 'text/html', 'cache-control': 'no-store' } })
    if (url.pathname.startsWith('/__fixture/')) {
      if (request.headers.get('x-fixture-control') !== control) return new Response(null, { status: 404 })
      if (url.pathname.endsWith('/lose-next')) loseNext = true
      else if (url.pathname.endsWith('/revoke')) await fixture.tokens.revokeToken(readOnly.plainTextToken)
      else return new Response(null, { status: 404 })
      return new Response('ok')
    }
    if (!url.pathname.startsWith('/api/patrol/')) return new Response(null, { status: 404 })
    const response = await fetch(`http://127.0.0.1:${fixture.server.port}${url.pathname}`, { method: request.method, headers: { accept: 'application/json', authorization: request.headers.get('authorization') ?? '', ...(request.method === 'POST' ? { 'content-type': 'application/json' } : {}) }, body: request.method === 'POST' ? await request.text() : undefined })
    const text = await response.text()
    if (request.method === 'POST' && loseNext) { loseNext = false; assert.equal(response.status, 200); return new Response('{', { headers: { 'content-type': 'application/json' } }) }
    return new Response(text, { status: response.status, headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' } })
  } })
  try {
    await writeFile(join(fixture.root, 'credentials.json'), JSON.stringify({ url: `http://127.0.0.1:${front.port}`, token: token.plainTextToken, readOnly: readOnly.plainTextToken, control }), { mode: 0o600 })
    const driver = await runDetachedCommand(
      process.execPath,
      [`--config=${join(fixture.root, 'bunfig.toml')}`, '--no-env-file', join(fixture.source, 'tests/helpers/patrol-review-browser-driver.ts')],
      { cwd: fixture.root, env: process.env, timeoutMs: 180_000 },
    )
    assert.equal(driver.timedOut, false, 'The browser driver must not time out')
    assert.equal(driver.exitCode, 0, 'The browser driver must pass')
    const stored = await fixture.call('GET', '/api/patrol/reviews/browser', token.plainTextToken)
    assert.deepEqual(stored.data.audit.map((entry: { action: string }) => entry.action), ['created', 'approved', 'consumed', 'denied'])
    const waiting = await fixture.call('GET', '/api/patrol/reviews/waiting', token.plainTextToken)
    assert.equal(waiting.data.audit.length, 1)
    console.log('PASS stored patrol decisions match the page')
  }
  finally { await front.stop(true) }
}
finally { await fixture.close() }
