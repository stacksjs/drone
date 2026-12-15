import assert from 'node:assert/strict'
import { click, launch, navigate, waitFor } from '@stacksjs/testing/browser'
import { chapters } from '../resources/functions/drone/agriculture/demo'

const site = new URL(process.argv[2]!)
assert((site.protocol === 'file:' && site.pathname.endsWith('.html')) || (['localhost', '127.0.0.1'].includes(site.hostname) && site.pathname === '/demo'))
const { cdp, close } = await launch({ shared: false, viewport: { width: 1280, height: 800 } })
const label = (selector: string) => cdp.evaluate<string>(`document.querySelector('${selector}')?.textContent.trim()`)
const press = (selector: string) => click(cdp, { selector })
async function see(selector: string, target: string, timeout = 5000) {
  await waitFor(async () => await label(selector) === target, timeout, { label: selector + ' ' + target })
}
async function goOffline() {
  await cdp.send('Network.enable', {})
  await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
}
try {
  if (site.protocol === 'file:') await goOffline()
  assert(await navigate(cdp, site.href))
  await see('#toggle', 'Play tour')
  if (site.protocol !== 'file:') await goOffline()
  await press('#toggle')
  await see('#clock', '1 / 12 s')
  await press('#toggle')
  await see('#toggle', 'Resume')
  const position = await label('#clock')
  await Bun.sleep(1100)
  assert.equal(await label('#clock'), position)
  await press('#toggle')
  await see('#toggle', 'Pause')
  for (const chapter of chapters) {
    await click(cdp, { selector: 'nav button', text: chapter.tab })
    await see('#metric', chapter.metric)
    await see('#toggle', 'Play scene')
    assert.equal(await cdp.evaluate('document.querySelectorAll("[data-tile]").length'), chapter.tiles.length)
    assert(await cdp.evaluate('document.documentElement.scrollWidth <= innerWidth'))
  }
  const choose = (text: string) => click(cdp, { selector: 'article button', text })
  await choose('20 ha')
  await see('#metric', '$24.35 per accepted ha')
  assert((await label('#farm-check')).includes('$696.00 more'))
  assert((await label('svg text')).includes('$24.35'))
  await choose('50 ha')
  assert((await label('#farm-check')).includes('$15.00 more'))
  await choose('60 ha')
  await see('#metric', '$13.52 per accepted ha')
  assert((await label('#farm-check')).includes('$212.00 less'))
  await press('#speed')
  await press('#speed')
  await see('#speed', 'Speed 4×')
  await press('#loop')
  await press('#single')
  await see('#clock', '10 / 12 s')
  await see('#clock', '0 / 12 s')
  await see('#chapter', 'Costs')
  await press('#loop')
  await see('#toggle', 'Replay')
  await press('#toggle')
  await see('#toggle', 'Pause')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 844, mobile: true, deviceScaleFactor: 1 })
  await press('#tour')
  for (const chapter of chapters) {
    await see('#chapter', chapter.tab, 9000)
    await see('#metric', chapter.metric)
    assert(await cdp.evaluate('document.documentElement.scrollWidth <= innerWidth'))
  }
  await see('#toggle', 'Replay')
  await choose('40 ha')
  await see('#metric', '$16.23 per accepted ha')
  assert(await cdp.evaluate('document.documentElement.scrollWidth <= innerWidth'))
  assert.deepEqual(cdp.errors, [])
  console.log('Eight offline farm scenes, pause, loop, replay and full mobile tour verified.')
}
finally { await close() }
