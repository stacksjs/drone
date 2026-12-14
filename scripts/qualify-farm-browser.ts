import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { click, launch, navigate, waitFor } from '@stacksjs/testing/browser'

const [siteUrl] = process.argv.slice(2)
assert(siteUrl, 'Supply the frontend URL printed by ./buddy dev')
const base = new URL(siteUrl)
assert(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) && ['http:', 'https:'].includes(base.protocol), 'Use a local Drone frontend')
const { cdp, close } = await launch({ shared: false, viewport: { width: 375, height: 844, mobile: true } })

const visibleText = (selector: string) => cdp.evaluate<string | null>(`document.querySelector(${JSON.stringify(selector)})?.textContent.trim() ?? null`)

async function waitForText(selector: string, expected: string) {
  await waitFor(async () => (await visibleText(selector))?.includes(expected), 15000, { label: `${selector}: ${expected}` })
}

async function setField(selector: string, value: string) {
  await cdp.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)})
    field.value = ${JSON.stringify(value)}
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new Event('change', { bubbles: true }))
    if (field.value !== ${JSON.stringify(value)}) throw new Error('Field did not accept the test value')
  })()`)
}

async function checkPage() {
  assert.deepEqual(cdp.errors, [])
  assert.equal(await cdp.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true, 'Page must fit a 375 px viewport')
}

const practiceRoot = mkdtempSync(join(tmpdir(), 'practice-'))
const practice = join(practiceRoot, 'participant')
try {
  const returns = join(practiceRoot, 'returns')
  const observer = join(practiceRoot, 'observer.json')
  mkdirSync(join(returns, 'soil'), { recursive: true })
  const kit = spawnSync('./buddy', ['farming:practice', 'examples', practice], { encoding: 'utf8', timeout: 30000 })
  assert.equal(kit.status, 0, kit.stderr)
  assert.equal(JSON.parse(kit.stdout).files, 14)
  assert(await navigate(cdp, new URL('/trial', base).href), 'Observer page must load')
  const trialRoot = mkdtempSync(join(tmpdir(), 'grower-walkthrough-'))
  try {
    await waitForText('main', 'Open task cards')
    const press = (text: string) => click(cdp, { selector: 'button', text })
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: trialRoot })
    await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
    await setField('#trial-mode', 'rehearsal')
    await setField('#trial-revision', 'invalid')
    await cdp.evaluate('document.querySelector("#trial-consent").click()')
    await press('Open task cards')
    await waitForText('[data-trial-error]', 'Git revision')
    await setField('#trial-revision', 'a'.repeat(40))
    await press('Open task cards')
    async function scoreTasks(titles: string[], profile: string) {
      for (const [index, title] of titles.entries()) {
        await waitForText('[data-trial-task]', title)
        await press('Start task')
        await press('Stop timer')
        await waitForText('[data-trial-check]', 'seconds')
        assert.equal(await cdp.evaluate('document.querySelector("#trial-hints").value'), '')
        await setField('#trial-result', index === 1 ? 'incomplete' : 'completed')
        await setField('#trial-confusion', index === 1 ? 'interpretation' : 'none')
        await setField('#trial-requests', '1')
        await setField('#trial-hints', index === 2 ? '1' : '0')
        await setField('#trial-corrections', '0')
        await checkPage()
        await press('Record task')
      }
      await waitForText('[data-trial-progress]', '5 of 5')
      await setField('#trial-disposition', 'needs-changes')
      await press('Prepare report')
      await waitForText('[data-trial-summary]', '4 completed · 3 without hints · 0 unattempted')
      await click(cdp, { selector: 'a', text: 'Download walkthrough' })
      const path = join(trialRoot, 'grower-walkthrough.json')
      await waitFor(() => existsSync(path), 5000, { label: 'Saved walkthrough' })
      const check = spawnSync('./buddy', ['farming:trial', path], { encoding: 'utf8', timeout: 30000 })
      assert.equal(check.status, 0, check.stderr)
      if (profile === 'grower-ground-v1') copyFileSync(path, observer)
      rmSync(path)
      const report = JSON.parse(check.stdout)
      assert.equal(report.profile, profile)
      assert.deepEqual([report.mode, report.disposition, report.completed, report.unassisted, report.fieldAcceptanceVerified],
        ['rehearsal', 'needs-changes', 4, 3, false])
      assert(report.elapsedMs > 0)
      await setField('#trial-disposition', 'undecided')
      await waitFor(() => cdp.evaluate('!document.querySelector("[data-trial-download]")'), 5000)
      await press('Clear session')
      await press('Discard session')
      await waitForText('main', 'Open task cards')
      assert.equal(await cdp.evaluate('document.querySelector("#trial-consent").checked'), false)
      assert.equal(await cdp.evaluate('document.querySelector("#trial-revision").value'), '')
      assert.equal(await cdp.evaluate('document.querySelector("#trial-disposition")?.value ?? ""'), '')
      await checkPage()
    }
    await scoreTasks(['Survey evidence', 'Missing coverage', 'Original image', 'Animal observation', 'Water simulation'], 'grower-walkthrough-v1')
    await setField('#trial-profile', 'grower-ground-v1')
    await setField('#trial-mode', 'rehearsal')
    await setField('#trial-revision', 'b'.repeat(40))
    await cdp.evaluate('document.querySelector("#trial-consent").click()')
    await press('Open task cards')
    await scoreTasks(['Harvest uncertainty', 'Pest and damage checks', 'Fence inspection', 'Independent herd count', 'Soil at two depths'], 'grower-ground-v1')
    assert.equal(await cdp.evaluate('document.querySelector("#trial-profile").value'), 'grower-walkthrough-v1')
    console.log('PASS offline ground task cards, downloaded report, native review and reset')
    console.log('PASS offline grower rehearsal, assistance counts, private download, Buddy review and reset')
  }
  finally {
    rmSync(trialRoot, { recursive: true, force: true })
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' })
  }
  assert(await navigate(cdp, new URL('/herd', base).href), 'Herd count must load')
  const herdRoot = mkdtempSync(join(tmpdir(), 'blind-herd-'))
  try {
    const args = ['farming:herd', 'examples/herd/block.json', 'examples/herd/complete.json', '1796631300000']
    const view = ['--view', 'examples/herd/view.json']
    const issued = spawnSync('./buddy', [...args, join(herdRoot, 'review'), ...view], { encoding: 'utf8', timeout: 30000 })
    assert.equal(issued.status, 0, issued.stderr)
    const sheet = readFileSync(join(practice, 'herd/herd-sheet.json'), 'utf8')
    assert.doesNotMatch(sheet, /expectedHead|candidate|thermal|threshold|locations|groups|northMm/)
    const picture = readFileSync(join(practice, 'herd/view.png')).toString('base64')
    async function openPhoto(saved = '', wrong = false) {
      await cdp.evaluate(`(() => {
        const transfer = new DataTransfer()
        transfer.items.add(new File([${JSON.stringify(sheet)}], 'herd-sheet.json'))
        const bytes = Uint8Array.from(atob(${JSON.stringify(picture)}), c => c.charCodeAt(0))
        if (${wrong}) bytes[42] ^= 1
        transfer.items.add(new File([bytes], 'view.png', {type:'image/png'}))
        const saved = ${JSON.stringify(saved)}
        if (saved) transfer.items.add(new File([saved], 'saved.json'))
        const input = document.querySelector('#herd-files')
        input.files = transfer.files
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })()`)
    }
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: herdRoot })
    await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
    await openPhoto('', true)
    await waitForText('[data-herd-error]', 'matching worksheet')
    await openPhoto()
    await waitForText('[data-herd-total]', '0 marked')
    await waitFor(() => cdp.evaluate('document.querySelector("#herd-photo")?.naturalWidth === 640'), 5000)
    const press = (text: string) => click(cdp, { selector: 'button', text })
    const photoWidth = () => cdp.evaluate<number>('document.querySelector("#herd-photo").getBoundingClientRect().width')
    const originalWidth = await photoWidth()
    await press('Enlarge')
    await waitForText('body', 'Fit view')
    assert((await photoWidth()) >= originalWidth * 1.9, 'Enlarged photo must fill twice the review width')
    await press('Fit view')
    for (const [x, y] of [[148, 120], [528, 120], [312, 220], [388, 240], [80, 320]]) {
      const pos = await cdp.evaluate<{ x: number, y: number }>(`(() => {
        const photo = document.querySelector('#herd-photo')
        photo.scrollIntoView({block:'center'})
        const r = photo.getBoundingClientRect()
        return {x:r.left+r.width*${x}/640, y:r.top+r.height*${y}/400}
      })()`)
      for (const type of ['mousePressed', 'mouseReleased'])
        await cdp.send('Input.dispatchMouseEvent', { type, ...pos, button: 'left', clickCount: 1 })
    }
    await waitForText('[data-herd-total]', '5 marked')
    assert.equal(await cdp.evaluate('document.querySelectorAll("svg circle[cx]").length'), 5)
    assert(await cdp.evaluate(`(() => {
      const photo = document.querySelector('#herd-photo').getBoundingClientRect()
      const marker = document.querySelector('svg circle[cx]').getBoundingClientRect()
      return Math.abs(marker.left + marker.width/2 - photo.left - photo.width * 148/640) < 2
        && Math.abs(marker.top + marker.height/2 - photo.top - photo.height * 120/400) < 2
    })()`), 'A marker must overlay its selected pixel')
    await setField('#herd-observer', 'observer-b')
    await setField('#herd-seconds', '420')
    await setField('#herd-visibility', 'full')
    await cdp.evaluate('document.querySelector("#herd-independent").click()')
    await press('Prepare count')
    await click(cdp, { selector: 'a', text: 'Download marks' })
    const path = join(herdRoot, 'herd-marks.json')
    await waitFor(() => existsSync(path), 5000, { label: 'Saved herd marks' })
    copyFileSync(path, join(returns, 'herd-marks.json'))
    const result = spawnSync('./buddy', [...args, join(herdRoot, 'checked'), ...view, '--reference', path], { encoding: 'utf8', timeout: 30000 })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout).comparison.scores, { matched: 4, missed: 1, falsePositives: 1, precision: 0.8, recall: 0.8 })
    await press('Undo last')
    await waitForText('[data-herd-total]', '4 marked')
    assert.equal(await cdp.evaluate('document.querySelectorAll("svg circle[cx]").length'), 4)
    assert.equal(await visibleText('[data-herd-download]'), null)
    await press('Clear review')
    await press('Discard this count')
    await openPhoto(readFileSync(path, 'utf8'))
    await waitForText('[data-herd-total]', '5 marked')
    const saved = JSON.parse(readFileSync(path, 'utf8')).marks as { x: number, y: number }[]
    assert.deepEqual(await cdp.evaluate(`Array.from(document.querySelectorAll('svg circle[cx]'), marker => [
      Number(marker.getAttribute('cx')), Number(marker.getAttribute('cy'))
    ])`), saved.map(({ x, y }) => [(x + 0.5) * 1000 / 640, (y + 0.5) * 1000 / 400]))
    await checkPage()
    console.log('PASS offline herd marks, wrong image refusal, downloaded reference through Buddy, undo and resume')
  }
  finally {
    rmSync(herdRoot, { recursive: true, force: true })
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' })
  }

  assert(await navigate(cdp, new URL('/mapping', base).href), 'Mapping page must load')
  await click(cdp, { selector: 'button', text: 'Run survey scenario' })
  await click(cdp, { selector: 'button', text: 'End of recording' })
  await waitForText('[data-mapping-outcome]', 'Recording outcome: completed')
  await waitForText('[data-mapping-outcome]', 'Modeled board neutral: yes')
  await waitForText('[data-mapping-quality]', 'complete-collection')
  await waitForText('[data-mapping-photo]', '.png')
  await checkPage()
  const loaded = async () => waitFor(() => cdp.evaluate('document.querySelector("[data-mapping-raster]")?.naturalWidth === 96'), 5000)
  await loaded()
  await cdp.evaluate('globalThis.firstSurveyPreview = document.querySelector("[data-mapping-raster]").src')
  await setField('#mapping-shutter', 'rolling')
  await waitForText('main', 'No recording yet')
  assert.equal(await visibleText('[data-mapping-photo]'), null)
  await click(cdp, { selector: 'button', text: 'Run survey scenario' })
  await click(cdp, { selector: 'button', text: 'End of recording' })
  await waitForText('[data-mapping-outcome]', 'Recording outcome: completed')
  await waitForText('[data-mapping-shutter]', '12 ms from top to bottom')
  await loaded()
  assert(await cdp.evaluate('document.querySelector("[data-mapping-raster]").src !== globalThis.firstSurveyPreview'))
  await checkPage()
  console.log('PASS mapping receipt and distinct acknowledged midpoint and rolling exposures')

  assert(await navigate(cdp, new URL('/agriculture', base).href), 'Agriculture page must load')
  await click(cdp, { selector: 'button', text: 'Run scouting route' })
  await waitForText('[data-agriculture-status]', 'completed')
  await waitForText('[data-agriculture-captures]', '32')
  assert.equal(await cdp.evaluate('document.querySelectorAll("[aria-labelledby=agriculture-parcels] tbody tr").length'), 2)
  await waitFor(() => cdp.evaluate('Array.from(document.querySelectorAll("main img")).filter(image => image.complete && image.naturalWidth > 0).length === 2'), 5000, { label: 'Decoded sampling layer and visible source image' })
  await click(cdp, { selector: 'button', text: 'Clear field observations' })
  assert.equal(await visibleText('[data-agriculture-status]'), null)
  await click(cdp, { selector: 'button', text: 'Run scouting route' })
  await waitForText('[data-agriculture-captures]', '32')

  await setField('#agriculture-frame', 'photo-0016')
  await setField('#agriculture-animal', 'selected-light-animal')
  await setField('#agriculture-observer', 'test-operator')
  await setField('#agriculture-pixel-x', '60')
  await setField('#agriculture-pixel-y', '33')
  await setField('#agriculture-note', 'Operator-selected example')
  await click(cdp, { selector: 'button[type=submit]', text: 'Record selected animal' })
  await waitForText('[data-agriculture-observation]', 'selected-light-animal / test-operator')
  await waitForText('[aria-labelledby=agriculture-livestock] ol', 'Original capture photo-0016, pixel 60, 33.')
  await setField('#agriculture-frame', 'photo-0001')
  await waitFor(() => cdp.evaluate('!document.querySelector("[data-agriculture-observation]")'), 5000, { label: 'Observation is absent from a different capture' })
  await setField('#agriculture-frame', 'photo-0016')
  await waitForText('[data-agriculture-observation]', 'selected-light-animal / test-operator')
  await checkPage()
  console.log('PASS nominal crop scouting, parcel report and source-bound animal observation')

  await setField('#agriculture-note', 'Keep this draft')
  await click(cdp, { selector: 'a', text: 'Inspect North parcel photo' })
  await waitForText('[data-sample-photo]', 'photo-0006 / pixel 52, 44')
  await waitFor(() => cdp.evaluate('document.querySelector("[data-sample-photo] img")?.naturalWidth > 0'), 5000, { label: 'Decoded source photo' })
  assert.deepEqual(await cdp.evaluate('["frame","pixel-x","pixel-y","note"].map(id => document.querySelector("#agriculture-" + id).value)'), ['photo-0016', '48', '36', 'Keep this draft'])
  await setField('#agriculture-row', '')
  await waitForText('[data-agriculture-cell]', 'outside grid')
  assert.equal(await visibleText('[data-sample-photo]'), null)
  await checkPage()
  await setField('#agriculture-scenario', 'band-skew')
  await click(cdp, { selector: 'button', text: 'Run scouting route' })
  await waitForText('[data-agriculture-status]', 'aborted / agriculture-band-synchronization')
  assert.equal(await visibleText('[data-agriculture-captures]'), '1')
  const missing = await cdp.evaluate<number[]>('Array.from(document.querySelectorAll("[aria-labelledby=agriculture-parcels] tbody tr"), row => Number(row.cells[3].textContent))')
  assert.equal(missing.length, 2)
  assert(missing.some(area => area > 0), 'An unobserved area must remain visible in the parcel report')
  assert.equal(await visibleText('[data-agriculture-observation]'), null)
  await checkPage()
  await waitForText('[data-coverage]', 'South parcel / Partial')
  await waitForText('[data-coverage]', 'Observed 0.960 m² / Missing 0.320 m²')
  await waitForText('[data-coverage]', 'Nominal observed 1.280 m²')
  await waitForText('[data-coverage]:last-child', 'North parcel / Unseen')
  assert.equal(await visibleText('[data-sample-photo]'), null)
  await click(cdp, { selector: 'a', text: 'Inspect South parcel photo' })
  await waitForText('[data-sample-photo]', 'photo-0001 / pixel 50, 69')
  await click(cdp, { selector: 'a', text: 'Find North parcel gap' })
  await waitForText('[data-gap]', 'No qualified sample')
  assert.equal(await visibleText('[data-sample-photo]'), null)
  await checkPage()
  await click(cdp, { selector: 'button', text: 'Clear field observations' })
  await click(cdp, { selector: 'button', text: 'Run scouting route' })
  await waitForText('[data-coverage]', 'South parcel / Partial')
  assert(!(await visibleText('[data-coverage]'))?.includes('Nominal observed'))
  console.log('PASS parcel comparison, gap inspection, source photo, independent animal draft and reset')
  console.log('PASS band synchronization abort and missing parcel support on the rendered page')

  assert(await navigate(cdp, new URL('/harvest', base).href), 'Harvest review must load')
  const selectVisit = async (directory: string, wrong = false) => {
    const files = await Promise.all(['plan', 'samples', 'review', 'independent', 'outcomes'].map(async name => {
      const folder = wrong && name === 'samples' ? 'trial/' : directory
      return [name + '.csv', await Bun.file(folder ? 'examples/harvest/' + folder + name + '.csv' : join(practice, 'harvest', name + '.csv')).text()]
    }))
    await cdp.evaluate(`(() => {
      const input = document.querySelector('#harvest-files')
      if (input.disabled) throw new Error('File selection disabled')
      const transfer = new DataTransfer()
      for (const [name, text] of ${JSON.stringify(files)}) transfer.items.add(new File([text], name))
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
  }
  await setField('#harvest-time', '2026-09-02T11:00:00Z')
  await selectVisit('')
  await waitForText('[data-harvest-source]', 'synthetic / field-a / rev-03')
  await waitForText('[data-harvest-checks]', 'False ready 1 of 1')
  await waitForText('[data-harvest-checks]', 'Missed ready 1 of 1')
  await waitForText('[data-harvest-zone]:nth-child(3)', 'conflicting samples')
  await waitForText('[data-harvest-zone]:nth-child(3)', 'unknown')
  await waitForText('[data-harvest-zone]:nth-child(3)', 'Action harvested')
  await waitForText('[data-harvest-zone]:nth-child(4)', 'No original samples')
  await checkPage()
  await selectVisit('', true)
  await waitForText('[data-harvest-error]', 'Review unavailable')
  assert.equal(await visibleText('[data-harvest-zone]'), null)
  await selectVisit('trial/')
  await waitForText('[data-harvest-trial]', 'Trial criteria met')
  await waitForText('[data-harvest-checks]', 'Labour saved 600 person-seconds')
  assert.equal(await cdp.evaluate('document.querySelectorAll("[data-harvest-zone]").length'), 2)
  await checkPage()
  await setField('#harvest-time', '2026-09-02T12:00:00Z')
  assert.equal(await visibleText('[data-harvest-trial]'), null)
  await click(cdp, { selector: 'button', text: 'Clear harvest review' })
  assert.equal(await cdp.evaluate('document.querySelector("#harvest-time").value'), '')
  console.log('PASS harvest decisions, unknowns, evidence mismatch, paired labour and cutoff reset')

  assert(await navigate(cdp, new URL('/soil', base).href), 'Soil walk must load')
  const soilRoot = mkdtempSync(join(tmpdir(), 'blind-soil-'))
  try {
    const command = ['farming:canopy', 'examples/canopy/before.json', '--soil-plan', 'examples/canopy/soil-plan.json']
    const walk = join(soilRoot, 'walk')
    const setup = spawnSync('./buddy', [...command, '--walk', walk], { encoding: 'utf8' })
    assert.equal(setup.status, 0, setup.stderr)
    const roster = readFileSync(join(walk, 'blind/soil-walk.json'), 'utf8')
    assert.doesNotMatch(roster, /threshold|thermal|warm|cool|waterPpm/)
    async function openRoster(saved?: string, sheet = roster) {
      await cdp.evaluate(`(() => {
        const transfer = new DataTransfer()
        transfer.items.add(new File([${JSON.stringify(sheet)}], 'soil-walk.json'))
        const saved = ${JSON.stringify(saved ?? '')}
        if (saved) transfer.items.add(new File([saved], 'saved.json'))
        const input = document.querySelector('#soil-files')
        input.files = transfer.files
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })()`)
    }
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: soilRoot })
    await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
    await openRoster()
    await waitForText('[data-soil-progress]', '0 of 7 recorded')
    assert.equal(await visibleText('[data-soil-download]'), null)
    for (const [name, value] of Object.entries({
      index: '0', readingId: 'first', probeId: 'probe-a', calibrationId: 'meter-a', depthMm: '200',
      eastM: '500001', northM: '4100005', positionBoundM: '1', utc: new Date(1796641210000).toISOString(),
      clockBoundMs: '200', water: '14.5001', error: '1',
    })) await setField('#soil-' + name, value)
    await click(cdp, { selector: 'button', text: 'Record reading' })
    await waitForText('[data-soil-error]', 'Reading not saved')
    assert.equal(await visibleText('[data-soil-download]'), null)
    await setField('#soil-positionBoundM', '0.15')
    await click(cdp, { selector: 'button', text: 'Record reading' })
    await waitForText('[data-soil-progress]', '1 of 7 recorded')
    await checkPage()
    const path = join(soilRoot, 'soil-checks.json')
    await click(cdp, { selector: 'a', text: 'Download recorded readings' })
    await waitFor(() => existsSync(path), 5000, { label: 'Saved soil check file' })
    const saved = readFileSync(path, 'utf8')
    const returned = spawnSync('./buddy', [...command, '--soil-checks', path], { encoding: 'utf8' })
    assert.equal(returned.status, 2, returned.stderr)
    const result = JSON.parse(returned.stdout).soil
    assert.equal(result.sites[0].reading.waterPpm, 145001)
    assert.equal(result.sites[0].reading.errorPpm, 10000)
    assert.equal(result.comparison.unchecked, 6)
    await click(cdp, { selector: 'button', text: 'Clear soil walk' })
    await openRoster(saved.replace(JSON.parse(saved).visitSha256, '0'.repeat(64)))
    await waitForText('[data-soil-error]', 'matching saved')
    await openRoster(saved)
    await waitForText('[data-soil-progress]', '1 of 7 recorded')
    await click(cdp, { selector: 'button', text: 'Remove cell 0' })
    await waitForText('[data-soil-progress]', '0 of 7 recorded')
    assert.equal(await visibleText('[data-soil-download]'), null)
    await checkPage()
    console.log('PASS blind soil walk, boundary rejection, downloaded readings through Buddy, resume and removal')
    rmSync(path)
    const rootArgs = ['farming:roots', 'examples/roots/plan.json']
    const issued = join(soilRoot, 'issued'), checks = join(soilRoot, 'checks'), review = join(soilRoot, 'review')
    mkdirSync(checks)
    const planned = spawnSync('./buddy', [...rootArgs, issued], { encoding: 'utf8' })
    assert.equal(planned.status, 0, planned.stderr)
    for (const depth of ['200', '450']) {
      await click(cdp, { selector: 'button', text: 'Clear soil walk' })
      const sheet = readFileSync(join(practice, 'soil', depth, 'soil-walk.json'), 'utf8')
      assert.doesNotMatch(sheet, /wilting|depletion|fieldCapacity|grower/)
      await openRoster(undefined, sheet)
      await waitForText('[data-soil-progress]', '0 of 4 recorded')
      for (const [name, value] of Object.entries({
        index: '0', readingId: 'depth-' + depth, probeId: 'probe-a', calibrationId: 'meter-a', depthMm: depth,
        eastM: '500001', northM: '4100005', positionBoundM: '0.15', utc: new Date(depth === '200' ? 1796641210000 : 1796641240000).toISOString(),
        clockBoundMs: '200', water: depth === '200' ? '14.5001' : '18.5', error: '1',
      })) await setField('#soil-' + name, value)
      await click(cdp, { selector: 'button', text: 'Record reading' })
      await waitForText('[data-soil-progress]', '1 of 4 recorded')
      await click(cdp, { selector: 'a', text: 'Download recorded readings' })
      await waitFor(() => existsSync(path), 5000, { label: 'Saved depth reading' })
      copyFileSync(path, join(returns, 'soil', depth + '.json'))
      renameSync(path, join(checks, depth + '.json'))
    }
    const paired = spawnSync('./buddy', [...rootArgs, review, '--checks', checks, '--as-of', '1796641500000'], { encoding: 'utf8' })
    assert.equal(paired.status, 2, paired.stderr)
    const sites = JSON.parse(readFileSync(join(review, 'review.json'), 'utf8')).sites
    assert.deepEqual(sites.map((site: { decision: string }) => site.decision), ['review-irrigation', 'unavailable', 'unavailable', 'unavailable'])
    await checkPage()
    console.log('PASS offline two-depth soil review from mobile readings with three unsampled sites')
  }
  finally {
    rmSync(soilRoot, { recursive: true, force: true })
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' })
  }

  assert(await navigate(cdp, new URL('/ground', base).href), 'Ground checks must load')
  const groundRoot = mkdtempSync(join(tmpdir(), 'ground-walk-'))
  try {
    const pest = join(groundRoot, 'pest'), fence = join(groundRoot, 'fence')
    const issue = (args: string[], status: number) => {
      const result = spawnSync('./buddy', args, { encoding: 'utf8', timeout: 30000 })
      assert.equal(result.status, status, result.stderr)
      return JSON.parse(result.stdout)
    }
    const maps = join(groundRoot, 'maps')
    const campaign = issue(['mapping:register', 'examples/pests/route.json', 'examples/registration/campaign.json', maps], 0)
    issue(['farming:scout', maps, campaign.manifestSha256, '1796518500000', pest], 0)
    issue(['farming:fence', 'examples/fence/route.json', 'examples/fence/prior.json', 'examples/fence/today.json', '1796631300000', fence], 2)
    const material = (dir: string) => join(practice, dir === pest ? 'pests' : 'fence')
    const sheet = (dir: string) => join(material(dir), 'checks.csv')
    const press = (text: string) => click(cdp, { selector: 'button', text })
    const clearWalk = async () => { await press('Clear walk'); await press('Discard this walk') }
    async function openMap(dir: string, checks: string) {
      const map = readFileSync(join(material(dir), 'locations.geojson'), 'utf8')
      const csv = readFileSync(checks, 'utf8')
      await cdp.evaluate(`(() => {
        const transfer = new DataTransfer()
        transfer.items.add(new File([${JSON.stringify(map)}], 'locations.geojson'))
        transfer.items.add(new File([${JSON.stringify(csv)}], 'checks.csv'))
        const input = document.querySelector('#ground-files')
        input.files = transfer.files
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })()`)
    }
    await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
    await openMap(fence, sheet(pest))
    await waitForText('[data-ground-error]', 'matching checks CSV')
    for (const dir of [pest, fence]) {
      const crop = dir === pest, count = crop ? 96 : 4
      await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir })
      await openMap(dir, sheet(dir))
      await waitForText('[data-ground-task]', crop ? 'Pest inspection' : 'Fence damage')
      await waitForText('[data-ground-site]', crop ? 'cell-0' : 'span-01')
      await waitForText('[data-ground-finding]', 'unchecked')
      await press('Present')
      await waitForText('[data-ground-finding]', 'Recorded as present')
      if (crop) {
        await press('Weeds seen')
        await press('No damage')
        await waitForText('[data-ground-weeds]', 'Weeds / present')
        await waitForText('[data-ground-damage]', 'Crop damage / absent')
      }
      else assert.equal(await visibleText('[data-ground-weeds]'), null)
      await press('Next unchecked site')
      await waitForText('[data-ground-site]', crop ? 'cell-1' : 'span-02')
      if (crop) {
        await setField('#ground-query', 'cell-999')
        await press('Find')
        await waitForText('[data-ground-error]', 'exact sample ID')
        assert.equal(await cdp.evaluate('document.querySelectorAll("main button:disabled").length'), 9)
        await setField('#ground-query', 'cell-26')
        await press('Find')
        await waitForText('[data-ground-site]', 'cell-26')
        await waitForText('[data-ground-weeds]', 'Weeds / unchecked')
        await press('No weeds')
        await press('Damage seen')
      }
      await press('Absent')
      await waitForText('[data-ground-progress]', '2 of ' + count + ' checked')
      await checkPage()
      const path = join(dir, 'ground-checks.csv')
      await click(cdp, { selector: 'a', text: 'Download checks' })
      await waitFor(() => existsSync(path), 5000, { label: 'Exported ground checks' })
      copyFileSync(path, join(returns, crop ? 'pests.csv' : 'fence.csv'))
      const report = issue(['farming:compare', join(dir, 'survey.csv'), path], 0)
      assert.equal(report.unchecked, count - 2)
      assert.equal(report.version, crop ? 2 : 1)
      if (crop) {
        assert.equal(report.byWeeds.present.misses, 1)
        assert.equal(report.byWeeds.absent.falseAlarms, 1)
        assert.equal(report.byDamage.present.falseAlarms, 1)
        assert.equal(report.byDamage.unchecked.samples, 94)
      }
      assert.equal(report.misses, crop ? 1 : 0)
      assert.equal(report.falseAlarms, crop ? 1 : 0)
      assert.equal(report.flagged.present, crop ? 0 : 1)
      assert.equal(report.clear.absent, crop ? 0 : 1)
      await clearWalk()
      await openMap(dir, path)
      await waitForText('[data-ground-progress]', '2 of ' + count + ' checked')
      await waitForText('[data-ground-finding]', 'Recorded as present')
      if (crop) {
        await waitForText('[data-ground-weeds]', 'Weeds / present')
        await waitForText('[data-ground-damage]', 'Crop damage / absent')
        await press('Reset weeds')
        await waitForText('[data-ground-weeds]', 'Weeds / unchecked')
        await waitForText('[data-ground-finding]', 'Recorded as present')
      }
      await press('Unchecked')
      await waitForText('[data-ground-progress]', '1 of ' + count + ' checked')
      await clearWalk()
    }
    const review = () => spawnSync('./buddy', ['farming:trial', observer, '--kit', practice, '--returns', returns], { encoding: 'utf8' })
    const matched = review()
    assert.equal(matched.status, 0, matched.stderr + matched.stdout)
    const summary = JSON.parse(matched.stdout)
    assert.equal(summary.returns.allFilesMatch, true)
    assert.equal(summary.completed, 4)
    assert.equal(summary.returns.results[0].observer, 'incomplete')
    copyFileSync(join(returns, 'soil/200.json'), join(returns, 'soil/450.json'))
    const swapped = review()
    assert.equal(swapped.status, 2)
    assert.equal(JSON.parse(swapped.stdout).returns.results[4].status, 'invalid')
    console.log('PASS offline walkthrough against five mobile downloads, original ratings and wrong depth rejection')
    console.log('PASS blind pest and fence maps, wrong worksheet refusal, offline downloads, resume and native comparison')
  }
  finally {
    rmSync(groundRoot, { recursive: true, force: true })
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' })
  }

  assert(await navigate(cdp, new URL('/application', base).href), 'Application page must load')
  const modeledEmission = '[aria-labelledby=application-result] dd:first-of-type'
  const closure = '[aria-labelledby=application-closure] > p'
  await click(cdp, { selector: 'button', text: 'Run modeled route' })
  await waitForText('#application-result', 'dry-completed')
  assert.equal(Number.parseFloat((await visibleText(modeledEmission)) ?? ''), 0, 'Default dry mode must emit zero water')

  await setField('#application-mode', 'apply')
  await setField('#application-authority', 'grant')
  await click(cdp, { selector: 'button', text: 'Run modeled route' })
  await waitFor(async () => await visibleText('#application-result') === 'completed / stopped', 15000, { label: 'Authorized nominal application completes' })
  assert(Number.parseFloat((await visibleText(modeledEmission)) ?? '') > 0, 'The authorized water model must emit water')
  await waitForText(closure, 'Modeled closure verified in the independent tail')
  await waitFor(() => cdp.evaluate('Boolean(document.querySelector("[aria-labelledby=application-dose] img")?.naturalWidth)'), 5000, { label: 'Decoded dose map' })

  await setField('#application-scenario', 'master-stuck')
  await click(cdp, { selector: 'button', text: 'Run modeled route' })
  await waitForText('#application-result', 'blocked / application-barrier-position-disagreement')
  await waitForText(closure, 'Modeled closure unverified')
  await click(cdp, { selector: 'button', text: 'Independent tail end' })
  await waitForText('[aria-labelledby=application-rate]', 'No host observation at this epoch')
  assert(Number.parseFloat((await visibleText('[aria-labelledby=application-rate] dd')) ?? '') > 0, 'The independent tail must retain model flow after failed closure')
  await checkPage()
  console.log('PASS water dry run, authorized dose map and unverified shutdown on the rendered application page')

  await setField('#application-implement', 'aerial-water')
  await setField('#application-scenario', 'nominal')
  await setField('#application-authority', 'none')
  await click(cdp, { selector: 'button', text: 'Run modeled route' })
  await waitForText('#application-result', 'dry-completed')
  assert.equal(Number.parseFloat((await visibleText(modeledEmission)) ?? ''), 0, 'Aerial metering without the separate grant must emit zero')
  await waitForText('[data-application-aircraft]', 'landed')

  await setField('#application-authority', 'grant')
  await click(cdp, { selector: 'button', text: 'Run modeled route' })
  await waitForText('#application-result', 'completed / landed')
  assert(Number.parseFloat((await visibleText(modeledEmission)) ?? '') > 0, 'The authorized aerial run must meter water')
  await waitForText('[data-application-aircraft]', 'Energy above reserve')
  await waitForText(closure, 'Modeled closure verified in the independent tail')
  await waitFor(() => cdp.evaluate('Boolean(document.querySelector("[aria-labelledby=application-dose] img")?.naturalWidth)'), 5000, { label: 'Decoded aerial dose map' })

  await setField('#application-scenario', 'master-stuck')
  await click(cdp, { selector: 'button', text: 'Run modeled route' })
  await waitForText('#application-result', 'blocked / application-barrier-position-disagreement')
  await waitForText('[data-application-aircraft]', 'landed')
  await waitForText(closure, 'Modeled closure unverified')
  await checkPage()
  console.log('PASS aerial grant, dose, loaded landing and failed closure on the rendered application page')
}
finally {
  rmSync(practiceRoot, { recursive: true, force: true })
  await close()
}
