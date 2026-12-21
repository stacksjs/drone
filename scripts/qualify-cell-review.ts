import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { click, launch, navigate, waitFor } from '@stacksjs/testing/browser'
import { registerRgbCampaign } from '../resources/functions/drone/mapping/registered-rgb'
import { writeCellTrace } from '../resources/functions/drone/mapping/cell-trace'
import { rowPhaseInputs } from './seed-row-phase'
import { samplingInputs } from './seed-scouting-review'

const root = await mkdtemp(join(tmpdir(), 'cell review-'))
async function register(route: string, campaign: string, name: string) {
  const maps = join(root, name)
  const { manifestSha256 } = await registerRgbCampaign(route, campaign, maps)
  return { maps, manifestSha256 }
}

async function review() {
  await samplingInputs(root, 3, 'mixed')
  const mixed = await register(join(root, 'route.json'), join(root, 'campaign.json'), 'mixed')
  await samplingInputs(root, 3, 'dimming')
  const dimmed = await register(join(root, 'route.json'), join(root, 'campaign.json'), 'dimmed')
  await samplingInputs(root, 3, 'bands')
  const bands = await register(join(root, 'route.json'), join(root, 'campaign.json'), 'bands')
  await samplingInputs(root, 3, 'speck')
  const speck = await register(join(root, 'route.json'), join(root, 'campaign.json'), 'speck')
  const base = 'tests/fixtures/agriculture/unchanged-stripes/'
  const repeated = await register(base + 'route.json', base + 'campaign.json', 'repeated')
  const maize = 'tests/fixtures/agriculture/maize-offsets/'
  const shifted = await register(maize + 'route.json', maize + 'campaign.json', 'maize')
  const overlap = await register('examples/pests/route.json', 'examples/registration/campaign.json', 'overlap')
  const { plan, input } = await rowPhaseInputs(root)
  const rows = await register(plan, input, 'rows')
  const small = await rowPhaseInputs(root, 50)
  const staggered = await register(small.plan, small.input, 'small')
  const { cdp, close } = await launch({ shared: false, viewport: { width: 880, height: 816 } })
  try {
    await cdp.send('Network.enable')
    await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
    for (const [source, name, cell, label] of [
      [staggered, 'staggered', 'cell-19', 'Loss lacks color support'],
      [rows, 'row-shift', 'cell-19', 'Loss lacks color support'],
      [speck, 'speckled', 'cell-18', 'Light may explain loss'],
      [bands, 'variable', 'cell-18', 'Uneven light fits'],
      [bands, 'removed', 'cell-42', '0 of 9 green'],
      [dimmed, 'brightness', 'cell-18', 'Brightness change fits'],
      [dimmed, 'changed', 'cell-42', '0 of 9 green'],
      [mixed, 'unchanged', 'cell-18', 'Loss lacks color support'],
      [mixed, 'removal', 'cell-42', '0 of 9 green'],
      [repeated, 'reused', 'cell-0', 'Unknown cover'],
      [overlap, 'multiple', 'cell-42', '9 of 9 green'],
      [shifted, 'shifted', 'cell-43', 'Loss lacks color support'],
    ] as const) {
      const path = join(root, name)
      const report = await writeCellTrace(source.maps, source.manifestSha256, cell, path)
      assert.equal(report.treatmentAuthorized, false)
      const rows = (await readFile(join(path, 'samples.csv'), 'utf8')).trim().split('\n').slice(1)
      const links = rows.map(row => 'images/' + row.split(',')[6] + '.png')
      assert.equal(links.length, name === 'row-shift' || name === 'staggered' ? 200 : 18)
      const page = pathToFileURL(join(path, 'cell.svg')).href
      for (const mobile of [false, true]) {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: mobile ? 375 : 880, height: mobile ? 844 : 816, mobile, deviceScaleFactor: 1 })
        assert(await navigate(cdp, page))
        assert.equal(await cdp.evaluate('document.querySelector("g:nth-of-type(2) text").textContent'), 'Latest · ' + label)
        if (name === 'speckled') assert(await cdp.evaluate('document.documentElement.textContent.includes("Light fits 8 losses. Net loss left · 1. Required · 4.")'))
        if (name === 'staggered') {
          const labels = await cdp.evaluate('Array.from(document.querySelectorAll("g text:last-child"), el => el.textContent)')
          assert.deepEqual(labels, ['Staggered excess green · 37.40', 'Staggered excess green · 37.40'])
        }
        if (name === 'row-shift') {
          const labels = await cdp.evaluate('Array.from(document.querySelectorAll("g text:nth-last-child(2)"), el => el.textContent)')
          assert.deepEqual(labels, ['Fine grid excess green · 34.00', 'Fine grid excess green · 34.00'])
        }
        if (name === 'shifted') {
          const labels = await cdp.evaluate('Array.from(document.querySelectorAll("g text:nth-last-child(3)"), el => el.textContent)')
          assert.deepEqual(labels, ['Weighted excess green · 2.16', 'Weighted excess green · 1.67'])
        }
        assert.deepEqual(await cdp.evaluate('Array.from(document.querySelectorAll("a"), a => a.getAttribute("href"))'), links)
        const expected = new URL(links[mobile ? links.length / 2 + 4 : 4]!, page).href
        await click(cdp, { selector: 'g:nth-of-type(' + (mobile ? 2 : 1) + ') a:nth-of-type(5) rect' })
        await waitFor(async () => await cdp.evaluate('location.href') === expected && await cdp.evaluate('document.images[0]?.naturalWidth > 0'), 5000)
      }
    }
  }
  finally { await close() }
}

try {
  await review()
  console.log('Twelve offline cell reviews and source photo links passed at desktop and mobile widths.')
}
finally { await rm(root, { recursive: true, force: true }) }
