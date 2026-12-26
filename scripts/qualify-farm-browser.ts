import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { click, launch, navigate, waitFor } from '@stacksjs/testing/browser'
import { writeCompletedArtifact } from '../resources/functions/artifacts/completed-directory'
import { verifyVisitFolder } from '../resources/functions/drone/agriculture/visit-kit'
import { readMissionFile } from '../resources/functions/drone/missions/files'
import { exportObserverPage } from './export-farm-demo'
import { runAgricultureSuite, runHarvestSuite } from './farm-browser/agriculture-and-harvest'
import { runApplicationSuite } from './farm-browser/application'
import { parseFarmBrowserArgs, trialResult, type FarmBrowserContext, type FarmBrowserSuite, type VisitReceipt } from './farm-browser/context'
import { runGroundSuite } from './farm-browser/ground-and-scouting'
import { runHerdSuite, runMappingSuite } from './farm-browser/herd-and-mapping'
import { runMoistureSuite, runObserverSuite } from './farm-browser/moisture-and-observer'
import { runIrrigationSuite, runSoilSuite } from './farm-browser/soil-and-irrigation'
import { runSpawnSync as spawnSync } from './lib/bounded-spawn'
import {
  checkViewportFit,
  rememberExports,
  saveDownload as downloadFile,
  setField as setPageField,
  setOffline,
  visibleText as readVisibleText,
  waitForText as waitForPageText,
} from './lib/cdp-browser'

const parsed = parseFarmBrowserArgs(process.argv.slice(2))
const { visit, input, exportDirectory, suppliedRevision, suites } = parsed
const receipt: VisitReceipt | undefined = visit
  ? JSON.parse(await readMissionFile(join(visit, 'manifest.json'), { maxBytes: 4096, preserveBom: true }))
  : undefined
const siteUrl = visit ? pathToFileURL(join(visit, 'participant/index.html')).href : input!
const revision: string | undefined = visit ? receipt!.revision : suppliedRevision

if (visit && receipt) {
  assert.equal(receipt.profile, 'grower-visit-v1')
  for (const role of ['participant', 'observer'] as const) {
    const checked = await verifyVisitFolder(join(visit, role), receipt[role])
    assert.equal(checked.role, role)
    assert.equal(checked.revision, revision)
    assert.equal(checked.label, receipt.label)
  }
}

const rehearsal = new Map<string, Buffer>()
function retain(path: string, contents: string | Buffer) {
  if (!exportDirectory) return
  assert(!rehearsal.has(path))
  rehearsal.set(path, Buffer.from(contents))
}

const base = new URL(siteUrl)
const portable = base.protocol === 'file:' && !base.host && base.pathname.endsWith('/index.html')
assert(
  portable || (['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) && ['http:', 'https:'].includes(base.protocol)),
  'Use a local Drone frontend',
)

const practiceRoot = mkdtempSync(join(tmpdir(), 'practice-'))
const practice = join(practiceRoot, 'participant')
const reviewKit = join(practiceRoot, 'review')
const returns = join(practiceRoot, 'returns')
const observer = join(practiceRoot, 'observer.json')
let close: (() => Promise<void>) | undefined

const SUITE_RUNNERS: Record<FarmBrowserSuite, (ctx: FarmBrowserContext) => Promise<void>> = {
  moisture: runMoistureSuite,
  observer: runObserverSuite,
  herd: runHerdSuite,
  mapping: runMappingSuite,
  agriculture: runAgricultureSuite,
  harvest: runHarvestSuite,
  soil: runSoilSuite,
  irrigation: runIrrigationSuite,
  ground: runGroundSuite,
  application: runApplicationSuite,
}

const NEEDS_PRACTICE_KITS = new Set<FarmBrowserSuite>(['observer', 'herd', 'harvest', 'soil', 'irrigation', 'ground'])

try {
  const browser = await launch({ shared: false, viewport: { width: 375, height: 844, mobile: true } })
  const { cdp } = browser
  close = browser.close
  await rememberExports(cdp)

  function participantUrl(page: string) {
    return new URL(portable ? page + '.html' : '/' + page, base).href
  }

  async function restoreNetwork() {
    if (!portable) await setOffline(cdp, false)
  }

  const visibleText = (selector: string) => readVisibleText(cdp, selector)
  const saveDownload = (path: string, text: string) => downloadFile(cdp, path, { selector: 'a', text })
  const waitForText = (selector: string, expected: string) => waitForPageText(cdp, selector, expected)
  const setField = (selector: string, value: string) => setPageField(cdp, selector, value)
  const checkPage = () => checkViewportFit(cdp, 'Page must fit a 375 px viewport')

  let observerUrl = new URL('/trial', base).href
  if (portable) {
    const observerPage = visit ? join(visit, 'observer/index.html') : join(practiceRoot, 'Observer.html')
    if (!visit) writeFileSync(observerPage, exportObserverPage(), { flag: 'wx' })
    observerUrl = pathToFileURL(observerPage).href
    await setOffline(cdp, true)
  }
  else if (process.env.DRONE_TEST_PACKAGED_UI === '1') {
    observerUrl = process.env.DRONE_TEST_OBSERVER_URL ?? ''
    assert.match(observerUrl, /^http:\/\/127\.0\.0\.1:\d+\/trial$/)
    assert.notEqual(new URL(observerUrl).origin, base.origin)
    assert.equal((await fetch(new URL('/trial', base), { signal: AbortSignal.timeout(10_000) })).status, 404)
  }

  if (portable || process.env.DRONE_TEST_PACKAGED_UI === '1') {
    assert(await navigate(cdp, base.href))
    await waitForText('h1', 'Farm workspace')
    if (visit && receipt) assert.equal(await visibleText('[data-visit-label]'), 'Visit ' + receipt.label)
    assert.equal(await cdp.evaluate('document.querySelectorAll("a[href*=trial], a[href*=demo]").length'), 0)
    await checkPage()
    await click(cdp, { selector: 'a', text: 'Check pests or fence damage' })
    await waitForText('h1', 'Check crops or fences')
    assert.equal(await cdp.evaluate('document.querySelectorAll("a[href*=trial], a[href*=demo]").length'), 0)
    await waitFor(() => cdp.evaluate('!!document.querySelector("#ground-files")'), 5000)
    await checkPage()
    console.log('PASS packaged farm home and navigation to blind ground checks')
  }

  const ctx: FarmBrowserContext = {
    cdp,
    base,
    portable,
    observerUrl,
    visit,
    receipt,
    revision,
    practiceRoot,
    practice,
    reviewKit,
    returns,
    observer,
    participantUrl,
    restoreNetwork,
    visibleText,
    saveDownload,
    waitForText,
    setField,
    checkPage,
    retain,
    trialResult,
  }

  let kitsPrepared = false
  function preparePracticeKits() {
    if (kitsPrepared) return
    kitsPrepared = true
    mkdirSync(join(returns, 'soil'), { recursive: true })
    const kit = spawnSync('./buddy', ['farming:practice', 'examples', practice], { encoding: 'utf8', timeout: 30000 })
    assert.equal(kit.status, 0, kit.stderr)
    assert.equal(JSON.parse(kit.stdout).files, 14)
    const ready = spawnSync('./buddy', ['farming:practice', 'examples', reviewKit, '--review'], { encoding: 'utf8', timeout: 30000 })
    assert.equal(ready.status, 0, ready.stderr)
    assert.equal(JSON.parse(ready.stdout).files, 20)
  }

  for (const suite of suites) {
    if (NEEDS_PRACTICE_KITS.has(suite)) preparePracticeKits()
    await SUITE_RUNNERS[suite](ctx)
  }

  if (exportDirectory) {
    assert.equal(rehearsal.size, 19)
    const entries = Array.from(rehearsal, ([path, contents]) => ({ path, contents }))
    const files = entries.map(({ path, contents }) => ({ path, sha256: createHash('sha256').update(contents).digest('hex') }))
    const manifest = JSON.stringify({ profile: 'browser-rehearsal-v4', revision, synthetic: true, participantVerified: false, files }) + '\n'
    await writeCompletedArtifact(exportDirectory, entries, manifest)
    console.log('Rehearsal manifest digest ' + createHash('sha256').update(manifest).digest('hex'))
  }
}
finally {
  await close?.()
  rmSync(practiceRoot, { recursive: true, force: true })
}
