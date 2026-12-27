import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { click, launch, navigate, waitFor } from '@stacksjs/testing/browser'
import { collectSurveyCampaign } from '../resources/functions/drone/mapping/campaign-collection'
import { setOffline } from './lib/cdp-browser'
import strip from '../examples/survey-strip.json'
import fixture from '../examples/survey-two-packs.json'

const root = await mkdtemp(join(tmpdir(), 'campaign-browser-'))
let close: (() => Promise<void>) | undefined
try {
  const launched = await launch({ shared: false, viewport: { width: 800, height: 1054 } })
  const { cdp } = launched
  close = launched.close
  const short = { ...fixture, holes: [[[-.1, -.1], [.1, -.1], [.1, .1], [-.1, .1]]] }
  const rim = { ...fixture, holes: [[[-.1125, -.1125], [.1125, -.1125], [.1125, .1125], [-.1125, .1125]]] }
  await collectSurveyCampaign(rim, 100, undefined, join(root, 'rim'))
  await collectSurveyCampaign(fixture, 100, undefined, join(root, 'complete'))
  await collectSurveyCampaign(short, 12, undefined, join(root, 'interrupted'))
  await collectSurveyCampaign(strip, 120, undefined, join(root, 'strip'))
  await setOffline(cdp, true)
  for (const mobile of [false, true]) {
    if (mobile) await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 844, mobile: true, deviceScaleFactor: 1 })
    for (const name of ['complete', 'interrupted', 'strip', 'rim']) {
      const dir = join(root, name)
      const sources = (await readFile(join(dir, 'map.csv'), 'utf8')).trim().split('\n').slice(1)
      const photos = sources.map(row => row.split(',')[7]!).filter(Boolean)
      assert.equal(photos.length, name === 'complete' ? 4096 : name === 'strip' ? 2560 : name === 'rim' ? 3996 : 2826)
      assert(await navigate(cdp, pathToFileURL(join(dir, 'map.svg')).href))
      await waitFor(async () => await cdp.evaluate('document.querySelectorAll("a").length') === photos.length, 5000)
      assert.deepEqual(await cdp.evaluate('Array.from(document.querySelectorAll("a"), a => a.getAttribute("href"))'),
        photos.map(file => 'images/' + file))
      assert.equal(await cdp.evaluate(`document.querySelectorAll('a[tabindex="0"]').length`), new Set(photos).size)
      assert.equal(await cdp.evaluate(`document.querySelectorAll('a rect[fill="#ffe35a"]').length`),
        sources.filter(row => row.includes(',single,')).length)
      assert.equal(await cdp.evaluate(`document.querySelectorAll('rect[fill="#dc672d"]').length`),
        sources.filter(row => row.includes(',missing,')).length)
      assert(await cdp.evaluate('Array.from(document.querySelectorAll("text")).every(t => t.getComputedTextLength() <= 720)'))
      const { edge } = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')).map
      assert.equal(await cdp.evaluate('document.querySelector("#edge-summary").textContent'),
        'Edge dots · ' + edge.missing + ' missing · ' + edge.single + ' single · ' + edge.samples + ' checked')
      assert.equal(await cdp.evaluate(`document.querySelectorAll('circle[fill="#dc672d"]').length`), edge.missing)
      assert.equal(await cdp.evaluate(`document.querySelectorAll('circle[fill="#ffe35a"]').length`), edge.single)
      if (name === 'strip') assert.deepEqual([edge.missing, edge.single], [67, 2])
      if (name === 'rim') {
        const addresses = await cdp.evaluate<number[]>(`Array.from(document.querySelectorAll('a rect'), r =>
          Number(r.getAttribute('y')) * 64 + Number(r.getAttribute('x')))`)
        const visible = Array.from({ length: 4096 }, (_, i) => i)
          .filter(i => i % 64 < 27 || i % 64 > 36 || Math.floor(i / 64) < 27 || Math.floor(i / 64) > 36)
        assert.deepEqual(addresses, visible)
      }
      const index = name === 'interrupted' ? sources.filter(row => row.split(',')[7]).findIndex(row => row.includes(',single,')) : mobile ? 2400 : 1023
      await click(cdp, { selector: 'a:nth-of-type(' + (index + 1) + ') rect' })
      const expected = pathToFileURL(join(dir, 'images', photos[index]!)).href
      await waitFor(async () => await cdp.evaluate('location.href') === expected, 5000)
      assert.deepEqual(cdp.errors, [])
      console.log('PASS', mobile ? 'mobile' : 'desktop', name, photos.length, photos[index])
    }
  }
}
finally {
  await close?.()
  await rm(root, { recursive: true, force: true })
}
