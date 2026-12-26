import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { click, type launch, waitFor } from '@stacksjs/testing/browser'

export type CdpPage = Awaited<ReturnType<typeof launch>>['cdp']

export async function setOffline(cdp: CdpPage, offline = true): Promise<void> {
  if (offline) {
    await cdp.send('Network.enable')
    await cdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    })
    return
  }
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  })
}

export async function setDownloadDirectory(cdp: CdpPage, downloadPath: string | null): Promise<void> {
  if (downloadPath === null) {
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' })
    return
  }
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath })
}

export function visibleText(cdp: CdpPage, selector: string): Promise<string | null> {
  return cdp.evaluate<string | null>(`document.querySelector(${JSON.stringify(selector)})?.textContent.trim() ?? null`)
}

export async function waitForText(
  cdp: CdpPage,
  selector: string,
  expected: string,
  timeoutMs = 15000,
): Promise<void> {
  await waitFor(
    async () => (await visibleText(cdp, selector))?.includes(expected),
    timeoutMs,
    { label: `${selector}: ${expected}` },
  )
}

export async function setField(cdp: CdpPage, selector: string, value: string): Promise<void> {
  await cdp.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)})
    if (!field) throw new Error('Field not found: ' + ${JSON.stringify(selector)})
    field.value = ${JSON.stringify(value)}
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new Event('change', { bubbles: true }))
    if (field.value !== ${JSON.stringify(value)}) throw new Error('Field did not accept the test value')
  })()`)
}

export async function setFileInputFiles(cdp: CdpPage, selector: string, files: string[]): Promise<void> {
  const { root } = await cdp.send('DOM.getDocument', {}) as { root: { nodeId: number } }
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector }) as { nodeId: number }
  if (!Number.isSafeInteger(nodeId) || nodeId <= 0) {
    throw new Error(`File input not found: ${selector}`)
  }
  await cdp.send('DOM.setFileInputFiles', { nodeId, files })
}

export interface VirtualFileEntry {
  name: string
  content: string
  encoding?: 'utf8' | 'base64'
  type?: string
}

export async function setVirtualFiles(
  cdp: CdpPage,
  selector: string,
  files: readonly VirtualFileEntry[],
  options: { dispatchChange?: boolean, requireEnabled?: boolean } = {},
): Promise<void> {
  const dispatchChange = options.dispatchChange ?? true
  const requireEnabled = options.requireEnabled ?? false
  await cdp.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)})
    if (!input) throw new Error('File input not found: ' + ${JSON.stringify(selector)})
    if (${JSON.stringify(requireEnabled)} && input.disabled) throw new Error('File selection disabled')
    const transfer = new DataTransfer()
    for (const item of ${JSON.stringify(files)}) {
      const payload = item.encoding === 'base64'
        ? Uint8Array.from(atob(item.content), c => c.charCodeAt(0))
        : item.content
      transfer.items.add(item.type ? new File([payload], item.name, { type: item.type }) : new File([payload], item.name))
    }
    input.files = transfer.files
    if (${JSON.stringify(dispatchChange)}) input.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
}

export async function dispatchClickAt(cdp: CdpPage, x: number, y: number): Promise<void> {
  for (const type of ['mousePressed', 'mouseReleased'] as const)
    await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
}

export async function dispatchTapAt(cdp: CdpPage, x: number, y: number): Promise<void> {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

/**
 * Measure the page as a person sees it. After a click, scripts can find the new page's elements before all its
 * stylesheets arrive. Chrome paints nothing until they do, but a measurement forces a layout without them.
 */
export async function checkViewportFit(cdp: CdpPage, label = 'Page must fit viewport'): Promise<void> {
  await waitFor(() => cdp.evaluate<boolean>('document.readyState === "complete"'), 15000, { label: 'Loaded page before measuring its width' })
  assert.deepEqual(cdp.errors, [])
  const fit = await cdp.evaluate<{ fits: boolean }>(`(() => {
    const root = document.documentElement, width = root.clientWidth
    return {
      fits: root.scrollWidth <= width, page: location.pathname, scrollWidth: root.scrollWidth, clientWidth: width, innerWidth,
      readyState: document.readyState, stylesheets: document.styleSheets.length, fonts: document.fonts.status,
      past: Array.from(document.querySelectorAll('body *')).filter(node => node.getBoundingClientRect().right > width + 0.5).slice(0, 5)
        .map(node => node.tagName + '.' + String(node.getAttribute('class')).slice(0, 80) + ' ' + node.getBoundingClientRect().right.toFixed(1)),
    }
  })()`)
  assert(fit.fits, `${label}: ${JSON.stringify(fit)}`)
}

/**
 * Keep every file a page offers, so a check can read it. Offline pages may not fetch anything, their own files included.
 * Call this once, before the first page is opened.
 */
export async function rememberExports(cdp: CdpPage): Promise<void> {
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const offered = new Map(), create = URL.createObjectURL, revoke = URL.revokeObjectURL
    URL.createObjectURL = file => { const url = create.call(URL, file); offered.set(url, file); return url }
    URL.revokeObjectURL = url => { offered.delete(url); revoke.call(URL, url) }
    Object.defineProperty(window, '__offeredFiles', { value: offered })
  })()` })
}

/** The bytes behind a download link, found with a page expression. A released file is no longer offered. */
export async function offeredFile(cdp: CdpPage, link = `document.querySelector('a[download]')`): Promise<Buffer> {
  const bytes = await cdp.evaluate<number[]>(`(async () => {
    const link = ${link}
    if (!link?.href.startsWith('blob:')) throw new Error('Expected local export')
    const file = window.__offeredFiles.get(link.href)
    if (!file) throw new Error('This export was already released')
    return Array.from(new Uint8Array(await file.arrayBuffer()))
  })()`)
  assert(bytes.length > 0)
  return Buffer.from(bytes)
}

/**
 * Click a local export and wait until the file holds exactly what the page offered.
 * Chrome creates a download's file before it writes the content, so a name alone proves nothing.
 * Some pages prepare the file only when the link is used, so its content is read after the click for those.
 */
export async function saveDownload(
  cdp: CdpPage,
  path: string,
  target: { selector: string, text?: string },
  timeoutMs = 5000,
): Promise<void> {
  assert(!existsSync(path), 'Download target already exists')
  const name = basename(path)
  const link = `Array.from(document.querySelectorAll('a[download]')).find(a => a.download === ${JSON.stringify(name)})`
  const early = await cdp.evaluate<boolean>(`${link}?.getAttribute('href') !== '#'`) ? await offeredFile(cdp, link) : null
  await click(cdp, target)
  const bytes = early ?? await offeredFile(cdp, link)
  await waitFor(() => existsSync(path) && readFileSync(path).equals(bytes), timeoutMs, { label: 'Completed ' + name })
}
