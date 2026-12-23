import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { click, type launch, waitFor } from '@stacksjs/testing/browser'

type Page = Awaited<ReturnType<typeof launch>>['cdp']

/**
 * Click a local export and wait until the file holds exactly what the page offered.
 * Chrome creates a download's file before it writes the content, so a name alone proves nothing.
 */
export async function saveDownload(cdp: Page, path: string, target: { selector: string, text?: string }, timeoutMs = 5000) {
  assert(!existsSync(path), 'Download target already exists')
  const name = basename(path)
  const expected = await cdp.evaluate<number[]>(`(async () => {
    const link = Array.from(document.querySelectorAll('a[download]')).find(a => a.download === ${JSON.stringify(name)})
    if (!link?.href.startsWith('blob:')) throw new Error('Expected local export')
    const response = await fetch(link.href)
    return Array.from(new Uint8Array(await response.arrayBuffer()))
  })()`)
  assert(expected.length > 0)
  const bytes = Buffer.from(expected)
  await click(cdp, target)
  await waitFor(() => existsSync(path) && readFileSync(path).equals(bytes), timeoutMs, { label: 'Completed ' + name })
}
