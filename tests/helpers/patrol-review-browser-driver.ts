import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { startWorkspaceBrowser } from './workspace-browser'

// Separate from native Auth and SQLite. Credentials come from an owner-only fixture file.
const root = process.cwd()
assert(basename(root).startsWith('drone-patrol-review-'))
const data = JSON.parse(await readFile(join(root, 'credentials.json'), 'utf8')) as { url: string, token: string, readOnly: string, control: string }
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(data.url))
const control = async (action: string) => assert.equal((await fetch(`${data.url}/__fixture/${action}`, { headers: { 'x-fixture-control': data.control }, signal: AbortSignal.timeout(5000) })).status, 200)
const evidence = process.env.WORKSPACE_BROWSER_EVIDENCE ?? join(root, 'evidence')
await mkdir(evidence, { recursive: true })
const browser = await startWorkspaceBrowser(root, { field: '#patrol-key', status: '[data-patrol-status]', text: 'Not connected' })
const watchdog = setTimeout(() => { console.error('Patrol review browser watchdog expired'); void browser.close().finally(() => process.exit(1)) }, 70000)
const status = (value: string) => `document.querySelector('[data-patrol-status]')?.textContent.trim() === '${value}'`
const state = (flight: number, value: string) => `document.querySelectorAll('[data-patrol-state]')[${flight}]?.textContent.trim() === '${value}'`
const entries = (count: number) => `document.querySelectorAll('[data-patrol-audit]').length === ${count}`
try {
  const plain = await browser.page(`${data.url}/patrols`, false)
  await plain.fill('#patrol-key', 'browser'); await plain.fill('#patrol-token', data.token)
  await plain.click('Continue'); await Bun.sleep(100)
  assert(plain.requests.some(request => request.method === 'POST'), 'Submission without JavaScript must use POST')
  for (const request of plain.requests) assert(!request.url.includes(data.token) && !request.body.includes(data.token), 'Submission without JavaScript must omit the credential')
  plain.close()

  const page = await browser.page(`${data.url}/patrols`)
  await page.fill('#patrol-mode', 'create')
  await page.wait("!!document.querySelector('#patrol-session')", 'Create fields must appear')
  await page.fill('#patrol-key', 'browser'); await page.fill('#patrol-token', data.token)
  await page.fill('#patrol-session', '123'); await page.fill('#patrol-boot', '55')
  await page.click('Continue')
  await page.wait(`${status('Up to date')} && ${entries(1)}`, 'The created schedule must load')
  assert(await page.evaluate("(document.querySelector('#patrol-token')?.value ?? '') === ''"), 'The credential field must be cleared')
  await page.click('Approve')
  await page.wait(`${state(0, 'Approved')} && ${entries(2)}`, 'Approval must be saved')
  await page.screenshot(join(evidence, 'patrol-review-desktop.png'))
  await page.click('Record approval used')
  await page.wait(`${state(0, 'Approval used')} && ${entries(3)}`, 'Use of the approval must be saved')

  // The server saves this denial, then the page never receives a readable answer.
  await control('lose-next')
  await page.click('Deny')
  await page.click('Confirm deny')
  await page.wait(`${state(1, 'Denied')} && ${entries(4)}`, 'The saved denial must appear')
  await page.wait("document.body.textContent.includes('The interrupted request was saved.') && !document.querySelector('[data-patrol-unresolved]')", 'The audit must resolve the lost answer')
  assert.equal(await page.evaluate("[...document.querySelectorAll('button')].some(button => ['Approve', 'Deny', 'Record approval used'].includes(button.textContent.trim()))"), false)
  await page.screenshot(join(evidence, 'patrol-review-mobile.png'), 375, 900)
  assert.equal(await page.evaluate('Math.max(0, document.documentElement.scrollWidth - innerWidth)'), 0, 'The page must fit a phone')
  assert.deepEqual(await page.evaluate('({local:localStorage.length,session:sessionStorage.length})'), { local: 0, session: 0 })

  const reader = await browser.page(`${data.url}/patrols`)
  await reader.fill('#patrol-key', 'waiting'); await reader.fill('#patrol-token', data.readOnly); await reader.click('Continue')
  await reader.wait(status('Up to date'), 'A read-only credential may read')
  await reader.click('Approve')
  await reader.wait("document.querySelector('[role=alert]')?.textContent.includes('This credential may not do that')", 'A read-only credential must be refused')
  assert(await reader.evaluate(`${state(0, 'Waiting for review')} && ${entries(1)}`), 'A refusal must change nothing')
  await control('revoke')
  await reader.click('Refresh')
  await reader.wait(`${status('Not connected')} && ${entries(0)}`, 'A revoked credential must clear the records')
  for (const opened of [page, reader]) assert.deepEqual(opened.errors, [])
  console.log('PASS patrol review browser')
}
finally { clearTimeout(watchdog); await browser.close() }
