import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { click, navigate } from '@stacksjs/testing/browser'
import { exportFarmDemo } from '../export-farm-demo'
import { runSpawnSync as spawnSync } from '../lib/bounded-spawn'
import { setDownloadDirectory, setOffline } from '../lib/cdp-browser'
import type { FarmBrowserContext } from './context'

export async function runSoilSuite(ctx: FarmBrowserContext): Promise<void> {
  const { cdp, practice, returns, participantUrl, restoreNetwork, visibleText, saveDownload, waitForText, setField, checkPage } = ctx
  assert(await navigate(cdp, participantUrl('soil')), 'Soil walk must load')
  const soilRoot = mkdtempSync(join(tmpdir(), 'blind-soil-'))
  try {
    const command = ['farming:canopy', 'examples/canopy/before.json', '--soil-plan', 'examples/canopy/soil-plan.json']
    const walk = join(soilRoot, 'walk')
    const setup = spawnSync('./buddy', [...command, '--walk', walk], { encoding: 'utf8' })
    assert.equal(setup.status, 0, setup.stderr)
    const roster = readFileSync(join(walk, 'blind/soil-walk.json'), 'utf8')
    assert.doesNotMatch(roster, /threshold|thermal|warm|cool|waterPpm/)
    async function openRoster(saved?: string, sheet = roster, teams: string[] = []) {
      await cdp.evaluate(`(() => {
        const transfer = new DataTransfer()
        transfer.items.add(new File([${JSON.stringify(sheet)}], 'soil-walk.json'))
        const saved = ${JSON.stringify(saved ?? '')}
        if (saved) transfer.items.add(new File([saved], 'saved.json'))
        const teams = ${JSON.stringify(teams)}
        if (teams.length) {
          transfer.items.add(new File([teams[1]], 'readings-b.json'))
          transfer.items.add(new File([teams[0]], 'readings-a.json'))
        }
        const input = document.querySelector('#soil-files')
        input.files = transfer.files
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })()`)
    }
    await setDownloadDirectory(cdp, soilRoot)
    await setOffline(cdp, true)
    await openRoster()
    await waitForText('[data-soil-progress]', '0 of 7 recorded')
    await click(cdp, { selector: '[data-soil-check]' })
    await waitForText('[data-soil-position]', 'Choose a cell')
    assert.equal(await visibleText('[data-soil-download]'), null)
    for (const [name, value] of Object.entries({
      index: '0', readingId: 'first', probeId: 'probe-a', calibrationId: 'meter-a', depthMm: '200',
      eastM: '500001', northM: '4100005', positionBoundM: '1', utc: new Date(1796641210000).toISOString(),
      clockBoundMs: '200', water: '14.5001', error: '1',
    })) await setField('#soil-' + name, value)
    await setField('#soil-eastM', '500001.1')
    await setField('#soil-positionBoundM', '0.9')
    await click(cdp, { selector: '[data-soil-check]' })
    await waitForText('[data-soil-position]', 'touches its edge')
    await checkPage()
    await click(cdp, { selector: 'button', text: 'Record reading' })
    await waitForText('[data-soil-error]', 'Reading not saved')
    assert.equal(await visibleText('[data-soil-download]'), null)
    await setField('#soil-positionBoundM', '0.899999999')
    assert.equal(await visibleText('[data-soil-position]'), null)
    await click(cdp, { selector: '[data-soil-check]' })
    await waitForText('[data-soil-position]', 'fit inside cell 0')
    await setField('#soil-index', '1')
    assert.equal(await visibleText('[data-soil-position]'), null)
    await click(cdp, { selector: '[data-soil-check]' })
    await waitForText('[data-soil-position]', 'outside cell 1')
    await setField('#soil-index', '0')
    await setField('#soil-eastM', '500001')
    await setField('#soil-positionBoundM', '0.15')
    await click(cdp, { selector: '[data-soil-check]' })
    await waitForText('[data-soil-position]', 'fit inside cell 0')
    assert.equal(await visibleText('[data-soil-download]'), null)
    await click(cdp, { selector: 'button', text: 'Record reading' })
    await waitForText('[data-soil-progress]', '1 of 7 recorded')
    assert.equal(await visibleText('[data-soil-position]'), null)
    await checkPage()
    const path = join(soilRoot, 'soil-checks.json')
    await saveDownload(path, 'Download recorded readings')
    const saved = readFileSync(path, 'utf8')
    const returned = spawnSync('./buddy', [...command, '--soil-checks', path], { encoding: 'utf8' })
    assert.equal(returned.status, 2, returned.stderr)
    const result = JSON.parse(returned.stdout).soil
    assert.equal(result.sites[0].reading.waterPpm, 145001)
    assert.equal(result.sites[0].reading.errorPpm, 10000)
    assert.equal(result.comparison.unchecked, 6)
    await click(cdp, { selector: 'button', text: 'Clear soil walk' })
    await click(cdp, { selector: 'button', text: 'Confirm clear soil walk' })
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
      await click(cdp, { selector: 'button', text: 'Confirm clear soil walk' })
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
      await saveDownload(path, 'Download recorded readings')
      copyFileSync(path, join(returns, 'soil', depth + '.json'))
      renameSync(path, join(checks, depth + '.json'))
    }
    const paired = spawnSync('./buddy', [...rootArgs, review, '--checks', checks, '--as-of', '1796641500000'], { encoding: 'utf8' })
    assert.equal(paired.status, 2, paired.stderr)
    const sites = JSON.parse(readFileSync(join(review, 'review.json'), 'utf8')).sites
    assert.deepEqual(sites.map((site: { decision: string }) => site.decision), ['review-irrigation', 'unavailable', 'unavailable', 'unavailable'])
    await checkPage()
    console.log('PASS offline two-depth soil review from mobile readings with three unsampled sites')
    const teamChecks = join(soilRoot, 'team-checks'), teamReview = join(soilRoot, 'team-review')
    mkdirSync(teamChecks)
    for (const depth of ['200', '450']) {
      await click(cdp, { selector: 'button', text: 'Clear soil walk' })
      await click(cdp, { selector: 'button', text: 'Confirm clear soil walk' })
      const sheet = readFileSync(join(practice, 'soil', depth, 'soil-walk.json'), 'utf8')
      const source = JSON.parse(readFileSync(join('examples/roots/checks', depth + '.json'), 'utf8'))
      const a = JSON.stringify({ ...source, readings: source.readings.slice(0, 1) })
      const b = JSON.stringify({ ...source, readings: source.readings.slice(1) })
      await openRoster(undefined, sheet, [a, a])
      await waitForText('[data-soil-error]', 'Could not combine readings')
      assert.equal(await visibleText('[data-soil-download]'), null)
      await openRoster(undefined, sheet, [a, b])
      await waitForText('[data-soil-teams]', 'Combined readings · ' + depth + ' mm')
      await waitForText('[data-soil-teams]', 'readings-a.json · 1 recorded')
      if (depth === '450') await waitForText('[data-soil-missing]', 'Missing cells · 3')
      assert.equal(await visibleText('#soil-index'), null)
      await checkPage()
      await saveDownload(path, 'Download recorded readings')
      assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), source)
      renameSync(path, join(teamChecks, depth + '.json'))
    }
    const combined = spawnSync('./buddy', [...rootArgs, teamReview, '--checks', teamChecks, '--as-of', '1796641500000'], { encoding: 'utf8' })
    assert.equal(combined.status, 2, combined.stderr)
    const teamSites = JSON.parse(readFileSync(join(teamReview, 'review.json'), 'utf8')).sites
    assert.deepEqual(teamSites.map((site: { decision: string }) => site.decision), ['review-irrigation', 'below-trigger', 'recheck', 'unavailable'])
    console.log('PASS offline two-team returns at two depths preserve missing cells and reproduce all four irrigation decisions')
  }
  finally {
    await setDownloadDirectory(cdp, null)
    await restoreNetwork()
    rmSync(soilRoot, { recursive: true, force: true })
  }
}

export async function runIrrigationSuite(ctx: FarmBrowserContext): Promise<void> {
  const { cdp, practiceRoot, reviewKit, returns, participantUrl, restoreNetwork, visibleText, waitForText, setField, checkPage } = ctx
  assert(await navigate(cdp, participantUrl('irrigation')), 'Irrigation review must load')
  try {
    await waitForText('main', 'Review irrigation needs')
    await setOffline(cdp, true)
    async function openRoots(folder: string, swapped = false) {
      const plan = readFileSync(join(reviewKit, 'irrigation/plan.json'), 'utf8')
      const shallow = readFileSync(join(folder, '200.json'), 'utf8')
      const deep = readFileSync(join(folder, '450.json'), 'utf8')
      await selectRoots([['450.json', swapped ? shallow : deep], ['plan.json', plan], ['200.json', shallow]])
    }
    async function selectRoots(files: string[][]) {
      await cdp.evaluate(`(() => {
        const input = document.querySelector('#irrigation-files')
        const transfer = new DataTransfer()
        for (const [name, text] of ${JSON.stringify(files)})
          transfer.items.add(new File([text], name))
        input.files = transfer.files
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })()`)
    }
    await setField('#irrigation-time', '2026-12-07T11:05:00Z')
    await openRoots(join(returns, 'soil'))
    await waitForText('[data-irrigation-summary]', '1 of 4 sites · 3 unresolved')
    await waitForText('[data-irrigation-detail]', '200 mm depth · 14.5001%')
    await waitForText('[data-irrigation-detail]', '450 mm depth · 18.5%')
    const edgeProfile = JSON.parse(readFileSync(join(returns, 'soil/450.json'), 'utf8'))
    const edgeFiles = [
      ['200.json', readFileSync(join(returns, 'soil/200.json'), 'utf8')],
      ['plan.json', readFileSync(join(reviewKit, 'irrigation/plan.json'), 'utf8')],
    ]
    Object.assign(edgeProfile.readings[0], { eastM: 500001.2, positionBoundM: 0.200000001 })
    await selectRoots([...edgeFiles, ['450.json', JSON.stringify(edgeProfile)]])
    await waitForText('[data-irrigation-detail]', 'Repeat closer to the planned centre')
    await waitForText('[data-irrigation-detail]', 'Depletion range · Unavailable')
    edgeProfile.readings[0].positionBoundM = 0.2
    await selectRoots([...edgeFiles, ['450.json', JSON.stringify(edgeProfile)]])
    await waitForText('[data-irrigation-detail]', 'Cell 0 · Review irrigation')
    await openRoots(join(reviewKit, 'irrigation'))
    await waitForText('[data-irrigation-summary]', '1 of 4 sites · 2 unresolved')
    await waitForText('[data-irrigation-detail]', 'Cell 0 · Review irrigation')
    await waitForText('[data-irrigation-detail]', 'Layer depletion · 43.4997 to 49.4997 mm')
    await waitForText('[data-irrigation-detail]', 'Layer depletion · 25.5 to 31.5 mm')
    await waitForText('[data-irrigation-detail]', '68.9997 to 80.9997 mm')
    assert.equal(await cdp.evaluate('document.querySelectorAll("[data-irrigation-cell]").length'), 4)
    await click(cdp, { selector: '[data-irrigation-map] g:nth-of-type(2) rect' })
    await waitForText('[data-irrigation-detail]', 'Cell 1 · Below threshold')
    await click(cdp, { selector: 'button', text: 'Next unresolved site' })
    await waitForText('[data-irrigation-detail]', 'Cell 2 · Recheck')
    await waitForText('[data-irrigation-detail]', '48 to 60 mm')
    await waitForText('[data-irrigation-detail]', 'Repeat the profile to check the threshold overlap.')
    await click(cdp, { selector: 'button', text: 'Next unresolved site' })
    await waitForText('[data-irrigation-detail]', '450 mm depth · Missing')
    await waitForText('[data-irrigation-detail]', 'Depletion range · Unavailable')
    await waitForText('[data-irrigation-detail]', 'Collect the missing reading.')
    await waitForText('[data-irrigation-return]', 'Collect at 450 mm depth.')
    await waitForText('[data-irrigation-return]', '2026-12-07T11:13:09.800Z')
    await click(cdp, { selector: 'button', text: 'Next unresolved site' })
    await waitForText('[data-irrigation-detail]', 'Cell 2 · Recheck')
    await setField('#irrigation-site', '3')
    await waitForText('[data-irrigation-detail]', '450 mm depth · Missing')
    await checkPage()
    await openRoots(join(reviewKit, 'irrigation'), true)
    await waitForText('[data-irrigation-error]', 'Review unavailable')
    assert.equal(await visibleText('[data-irrigation-map]'), null)
    await setField('#irrigation-time', '2026-12-07T11:14:00Z')
    await openRoots(join(reviewKit, 'irrigation'))
    await waitForText('[data-irrigation-detail]', 'Cell 0 · Review irrigation')
    await setField('#irrigation-site', '3')
    await waitForText('[data-irrigation-return]', 'Collect at 200, 450 mm depth.')
    await waitForText('[data-irrigation-return]', 'Repeat 200 mm too.')
    await setField('#irrigation-time', '2026-12-07T12:00:09.800Z')
    await openRoots(join(reviewKit, 'irrigation'))
    await waitForText('[data-irrigation-detail]', 'Cell 0 · Review irrigation')
    await waitForText('[data-irrigation-detail]', 'through 2026-12-07T12:00:09.800Z inclusive. First to expire · 200 mm.')
    await checkPage()
    assert.equal(await visibleText('[data-irrigation-return]'), null)
    await setField('#irrigation-time', '2026-12-07T12:00:09.801Z')
    await openRoots(join(reviewKit, 'irrigation'))
    await waitForText('[data-irrigation-detail]', 'stale')
    await waitForText('[data-irrigation-detail]', 'Depletion range · Unavailable')
    await waitForText('[data-irrigation-return]', 'Collect at 200, 450 mm depth.')
    await waitForText('[data-irrigation-return]', 'Repeat 450 mm too.')
    await setField('#irrigation-time', '2026-12-07T13:05:00Z')
    await openRoots(join(reviewKit, 'irrigation'))
    await waitForText('[data-irrigation-summary]', '0 of 4 sites · 4 unresolved')
    await waitForText('[data-irrigation-detail]', 'stale')
    await waitForText('[data-irrigation-detail]', 'Collect a fresh reading.')
    assert.equal(await visibleText('[data-layer-depletion]'), null)
    await setField('#irrigation-time', '2012-07-24T12:00:00Z')
    const colorado = ['plan.json', 'checks/75.json', 'checks/300.json', 'checks/600.json', 'checks/900.json']
      .map(name => [basename(name), readFileSync(join('examples/roots/colorado', name), 'utf8')])
    await selectRoots(colorado)
    await waitForText('[data-irrigation-detail]', 'Above field capacity by 2.55 mm.')
    await waitForText('[data-irrigation-detail]', 'Layer depletion · 17.1 mm')
    await waitForText('[data-irrigation-detail]', 'Layer depletion · 7.8 mm')
    await checkPage()
    await selectRoots(colorado.slice(0, -1))
    await waitForText('[data-irrigation-detail]', '900 mm depth · Missing')
    assert.equal(await visibleText('[data-layer-depletion]'), null)
    assert.equal(await visibleText('[data-layer-excess]'), null)
    await click(cdp, { selector: 'button', text: 'Clear irrigation review' })
    assert.equal(await visibleText('[data-irrigation-detail]'), null)
    assert.equal(await cdp.evaluate('document.querySelector("#irrigation-time").value'), '')
    await checkPage()
    if (process.env.DRONE_TEST_PACKAGED_UI !== '1') {
      const offline = join(practiceRoot, 'Irrigation.html')
      writeFileSync(offline, exportFarmDemo('irrigation'), { flag: 'wx' })
      assert(await navigate(cdp, pathToFileURL(offline).href))
      await waitForText('main', 'Review irrigation needs')
      assert(await cdp.evaluate('!document.querySelector(\'a[href^="/"]\')'))
      await setField('#irrigation-time', '2012-07-24T12:00:00Z')
      await selectRoots(colorado)
      await waitForText('[data-irrigation-detail]', 'Above field capacity by 3.6 mm.')
      await click(cdp, { selector: '[data-irrigation-detail] summary', text: 'Field capacity 27% · Layer details' })
      await waitForText('[data-irrigation-detail] details[open]', '150 mm thick')
      await checkPage()
    }
  }
  finally {
    await restoreNetwork()
  }
  console.log('PASS offline irrigation review with mobile downloads, four decisions, stale readings, wrong depth and reset')
}
