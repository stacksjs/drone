import { expect, test } from 'bun:test'
import { gzipSync } from 'node:zlib'
import { request } from 'node:http'
import { assertPortableAsset } from '../../scripts/build-farm-workspace'
import { farmIcon, farmPages, serveFarmWorkspace } from '../../resources/functions/drone/agriculture/workspace'

const snapshot = { '/': '<link href="/_stx/css.123abc.css">', [farmIcon]: '<svg/>', '/_stx/css.123abc.css': 'body{}',
  ...Object.fromEntries(farmPages.map(page => ['/' + page, 'Local ' + page])) }
const encode = (data: object) => gzipSync(JSON.stringify(data)).toString('base64')

test('farm assets distinguish relative module names from leaked build directories', () => {
  expect(() => assertPortableAsset('"resources/functions/drone/agriculture/trial-client.ts"', '/trial')).not.toThrow()
  for (const leak of ['"/trial"', '/trial/component.stx', 'file:///trial/components', '/trial-client.ts "/trial/a"', 'url(/trial/a.css)', 'root=/trial']) {
    expect(() => assertPortableAsset(leak, '/trial')).toThrow('Build path')
  }
  expect(() => assertPortableAsset('"/tmp/farm (2)/a"', '/tmp/farm (2)')).toThrow('Build path')
  expect(() => assertPortableAsset('"/tmp/farm%20day/a"', '/tmp/farm day')).toThrow('Build path')
})

test('the companion refuses partial snapshots or unrelated files', () => {
  expect(() => serveFarmWorkspace('broken')).toThrow()
  expect(() => serveFarmWorkspace(encode({ ...snapshot, '/ground': undefined }))).toThrow()
  for (const path of ['/api', '/.env', '/images/other.png', '/_stx/../data.js', '/_stx/runtime.a.js.map'])
    expect(() => serveFarmWorkspace(encode({ ...snapshot, [path]: 'unexpected' }))).toThrow()
})

test('the private workspace serves its own static pages only and closes on stop', async () => {
  const site = serveFarmWorkspace(encode(snapshot))
  try {
    expect(site.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
    const page = await fetch(site.url + 'ground')
    expect(await page.text()).toBe('Local ground')
    expect(page.headers.get('cache-control')).toBe('no-store')
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    const head = await fetch(site.url + '_stx/css.123abc.css', { method: 'HEAD' })
    expect(head.headers.get('content-type')).toContain('text/css')
    expect(await head.text()).toBe('')
    const wrongHost = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(site.url, { headers: { Host: 'example.org' } }, res => {
        res.resume()
        resolve(res.statusCode)
      })
      req.on('error', reject)
      req.end()
    })
    expect(wrongHost).toBe(403)
    for (const method of ['POST', 'PUT', 'DELETE'])
      expect((await fetch(site.url + 'ground', { method })).status).toBe(405)
    expect((await fetch(site.url, { headers: { Origin: 'https://example.org' } })).status).toBe(403)
    for (const name of ['.env', 'examples/farming-plan.json', 'incidents', 'ground?x=1'])
      expect((await fetch(site.url + name)).status).toBe(404)
  }
  finally { await site.stop() }
  await expect(fetch(site.url)).rejects.toThrow()
})

test('observer answers and page-specific assets stay off the participant origin', async () => {
  const bundle = encode({ ...snapshot, '/trial': '<link href="/_stx/css.abc123.css">Private cards', '/_stx/css.abc123.css': 'observer{}' })
  const participant = serveFarmWorkspace(bundle)
  const observer = serveFarmWorkspace(bundle, 'observer')
  try {
    expect(new URL(observer.url).origin).not.toBe(new URL(participant.url).origin)
    expect(await fetch(observer.url).then(r => r.text())).toContain('Private cards')
    for (const path of ['trial', 'trial/', 'trial.html', 'trial?observer=1', '?observer=1', '_stx/css.abc123.css'])
      expect((await fetch(participant.url + path)).status).toBe(404)
    for (const path of ['/', '/ground', '/_stx/css.123abc.css'])
      expect((await fetch(new URL(path, observer.url))).status).toBe(404)
    expect((await fetch(observer.url, { headers: { Origin: new URL(participant.url).origin } })).status).toBe(403)
    expect((await fetch(new URL('/_stx/css.abc123.css', observer.url))).status).toBe(200)
  }
  finally {
    await observer.stop()
    await participant.stop()
  }
})

test('demo pages and assets stay separate from both trial roles', async () => {
  const path = '/_stx/css.abc123.css'
  const bundle = encode({ ...snapshot, '/demo': '<link href="' + path + '">Farm tour', [path]: 'demo{}' })
  const demo = serveFarmWorkspace(bundle, 'demo')
  const participant = serveFarmWorkspace(bundle)
  const observer = serveFarmWorkspace(bundle, 'observer')
  try {
    expect(await fetch(demo.url).then(r => r.text())).toContain('Farm tour')
    expect(await fetch(new URL(path, demo.url)).then(r => r.text())).toBe('demo{}')
    for (const page of ['', ...farmPages.filter(p => p !== 'demo')])
      expect((await fetch(new URL('/' + page, demo.url))).status).toBe(404)
    for (const other of [observer, participant]) {
      for (const asset of [path, '/demo'])
        expect((await fetch(new URL(asset, other.url))).status).toBe(404)
    }
  }
  finally { await Promise.all([demo.stop(), participant.stop(), observer.stop()]) }
})

test('participant-only builds reject staff pages, unattached assets and missing participant pages', async () => {
  const files: Record<string, string> = { ...snapshot }
  delete files['/demo']
  delete files['/trial']
  for (const extra of [{ '/trial': 'private' }, { '/demo': 'private' }, { '/_stx/css.abc123.css': 'private' }, { '/soil': undefined }])
    expect(() => serveFarmWorkspace(encode({ ...files, ...extra }), 'participant-only')).toThrow()
  expect(() => serveFarmWorkspace(encode(files), 'observer')).toThrow()
  expect(() => serveFarmWorkspace(encode(files), 'demo')).toThrow()
  const server = serveFarmWorkspace(encode(files), 'participant-only')
  try {
    for (const path of ['trial', 'demo', 'trial.html', '?observer=1'])
      expect((await fetch(server.url + path)).status).toBe(404)
    expect(await fetch(server.url + 'soil').then(r => r.text())).toBe('Local soil')
  }
  finally { await server.stop() }
})
