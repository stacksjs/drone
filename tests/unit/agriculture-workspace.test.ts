import { expect, test } from 'bun:test'
import { gzipSync } from 'node:zlib'
import { request } from 'node:http'
import { farmIcon, farmPages, serveFarmWorkspace } from '../../resources/functions/drone/agriculture/workspace'

const snapshot = { '/': 'Home', [farmIcon]: '<svg/>', '/_stx/css.123abc.css': 'body{}',
  ...Object.fromEntries(farmPages.map(page => ['/' + page, 'Local ' + page])) }
const encode = (data: object) => gzipSync(JSON.stringify(data)).toString('base64')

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
