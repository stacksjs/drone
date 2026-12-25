import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { click, navigate, waitFor } from '@stacksjs/testing/browser'
import { exportObserverPage } from '../export-farm-demo'
import { runSpawnSync as spawnSync } from '../lib/bounded-spawn'
import { setDownloadDirectory, setOffline } from '../lib/cdp-browser'
import type { FarmBrowserContext } from './context'

export async function runMoistureSuite(ctx: FarmBrowserContext): Promise<void> {
  const { cdp, practiceRoot, participantUrl, restoreNetwork, visibleText, saveDownload, waitForText, setField, checkPage } = ctx
  assert(await navigate(cdp, participantUrl('moisture')), 'Moisture walk must load')
  await waitFor(() => cdp.evaluate('!!document.querySelector("#moisture-files")'), 5000)
  const moistureRoot = join(practiceRoot, 'moisture')
  mkdirSync(moistureRoot)
  try {
    await setDownloadDirectory(cdp, moistureRoot)
    await setOffline(cdp, true)
    const cutoff = '2026-09-02T11:00:00Z'
    const kit = join(practiceRoot, 'sampler')
    const issued = spawnSync('./buddy', ['farming:practice', 'examples', kit, '--moisture'], { encoding: 'utf8', timeout: 30000 })
    assert.equal(issued.status, 0, issued.stderr)
    assert.equal(JSON.parse(issued.stdout).profile, 'grower-moisture-v1')
    const plan = readFileSync(join(kit, 'plan.csv'), 'utf8')
    const card = readFileSync(join(kit, 'practice-card.txt'), 'utf8')
    assert(card.includes(cutoff))
    const readings = card.split('\n').filter(line => /^i[0-9]+ /.test(line))
    assert.equal(readings.length, 6)
    const file = join(moistureRoot, 'independent.csv')
    const press = (text: string) => click(cdp, { selector: 'button', text })
    async function openWalk(saved = '', assessment = cutoff, teams: string[] = []) {
      await setField('#moisture-cutoff', assessment)
      await cdp.evaluate(`(() => {
        const transfer = new DataTransfer()
        transfer.items.add(new File([${JSON.stringify(plan)}], 'plan.csv'))
        const saved = ${JSON.stringify(saved)}
        if (saved) transfer.items.add(new File([saved], 'independent.csv'))
        const teams = ${JSON.stringify(teams)}
        if (teams.length) {
          transfer.items.add(new File([teams[1]], 'independent-b.csv'))
          transfer.items.add(new File([teams[0]], 'independent-a.csv'))
        }
        const input = document.querySelector('#moisture-files')
        input.files = transfer.files
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })()`)
    }
    await openWalk()
    await waitForText('[data-moisture-progress]', '0 recorded')
    for (const [i, line] of readings.entries()) {
      const [sample, zone, east, north, radius, utc, moisture, error] = line.split(' | ')
      for (const [name, value] of Object.entries({ sample, zone, east, north, radius, utc, moisture, error }))
        await setField('#moisture-' + name, String(value))
      if (!i) {
        await waitForText('[data-moisture-bounds]', '500000 to 500050')
        await setField('#moisture-east', '500000.5')
        await press('Record sample')
        await waitForText('[data-moisture-error]', 'Sample not saved')
        assert.equal(await visibleText('[data-moisture-download]'), null)
        await setField('#moisture-east', '500030')
      }
      await press('Record sample')
      await waitForText('[data-moisture-progress]', (i + 1) + ' recorded')
      if (!i) {
        await saveDownload(file, 'Download independent samples')
        const saved = readFileSync(file, 'utf8')
        renameSync(file, join(moistureRoot, 'first.csv'))
        await press('Clear moisture walk')
        await press('Confirm clear moisture walk')
        await openWalk(saved)
        await waitForText('[data-moisture-progress]', '1 recorded')
      }
    }
    await waitForText('[data-moisture-progress]', '3 of 4 zones')
    await checkPage()
    await press('Remove i1')
    await waitForText('[data-moisture-progress]', '5 recorded')
    await saveDownload(file, 'Download independent samples')
    const firstTeam = readFileSync(join(moistureRoot, 'first.csv'), 'utf8')
    const secondTeam = readFileSync(file, 'utf8')
    renameSync(file, join(moistureRoot, 'second.csv'))
    await press('Clear moisture walk')
    await press('Confirm clear moisture walk')
    await openWalk('', cutoff, [firstTeam, firstTeam])
    await waitForText('[data-moisture-error]', 'Could not combine walks')
    assert.equal(await visibleText('[data-moisture-download]'), null)
    await openWalk('', cutoff, [firstTeam, secondTeam])
    await waitForText('[data-moisture-teams]', 'independent-b.csv · 5 recorded')
    await waitForText('[data-moisture-progress]', '6 recorded · 3 of 4 zones')
    assert.equal(await visibleText('#moisture-zone'), null)
    await checkPage()
    await saveDownload(file, 'Download independent samples')
    assert.equal(readFileSync(file, 'utf8'), readFileSync('examples/harvest/independent.csv', 'utf8'))
    const result = spawnSync('./buddy', ['farming:harvest', 'examples/harvest/plan.csv', 'examples/harvest/samples.csv', cutoff,
      '--review', 'examples/harvest/review.csv', '--independent', file], { encoding: 'utf8', timeout: 30000 })
    assert.equal(result.status, 2, result.stderr)
    const report = JSON.parse(result.stdout)
    assert.equal(report.harvestAuthorized, false)
    assert.deepEqual(report.validation.zones.map((z: { check: string }) => z.check), ['absent', 'present', 'present', 'unchecked'])
    console.log('PASS offline team moisture downloads reject duplicates and combine through Buddy harvest review')
    await press('Clear moisture walk')
    await press('Confirm clear moisture walk')
    await openWalk(readFileSync(file, 'utf8'))
    await waitForText('[data-moisture-progress]', '6 recorded')
    await press('Remove i6')
    await waitForText('[data-moisture-progress]', '5 recorded · 2 of 4 zones')
    await press('Clear moisture walk')
    await press('Confirm clear moisture walk')
    assert.equal(await visibleText('[data-moisture-download]'), null)
    const saved = readFileSync(file, 'utf8')
    await openWalk(saved, '2026-09-02T15:30:00Z')
    await waitForText('[data-moisture-progress]', '6 recorded · 3 of 4 zones')
    assert.equal(await visibleText('[data-moisture-older]'), null)
    await press('Clear moisture walk')
    await press('Confirm clear moisture walk')
    await openWalk(saved, '2026-09-02T15:30:01Z')
    await waitForText('[data-moisture-progress]', '6 recorded · 2 of 4 zones')
    await waitForText('[data-moisture-older]', 'Outside the time window · 1')
    await click(cdp, { selector: '[data-moisture-pending]' })
    await waitForText('[data-moisture-zones]', '1 in window · 1 short of minimum · 1 older')
    assert.deepEqual(await cdp.evaluate('Array.from(document.querySelectorAll("[data-moisture-zones] li"), row => row.firstElementChild.textContent.trim())'), ['plot-01', 'plot-04'])
    await checkPage()
    renameSync(file, join(moistureRoot, 'original.csv'))
    await saveDownload(file, 'Download independent samples')
    assert.equal(readFileSync(file, 'utf8'), saved)
    await press('Clear moisture walk')
    await press('Confirm clear moisture walk')
    console.log('PASS resumed moisture walk checks the exact cutoff, names short zones and retains older samples')
    console.log('PASS offline independent harvest samples through Buddy, edge rejection, resume, removal and uncovered zone')
  }
  finally {
    await restoreNetwork()
    await setDownloadDirectory(cdp, null)
  }
}

export async function runObserverSuite(ctx: FarmBrowserContext): Promise<void> {
  const { cdp, observerUrl, visit, receipt, revision, observer, restoreNetwork, visibleText, saveDownload, waitForText, setField, checkPage, retain, trialResult } = ctx
  assert(await navigate(cdp, observerUrl), 'Observer page must load')
  const trialRoot = mkdtempSync(join(tmpdir(), 'grower-walkthrough-'))
  try {
    await waitForText('main', 'Open task cards')
    const press = (text: string) => click(cdp, { selector: 'button', text })
    await setDownloadDirectory(cdp, trialRoot)
    await setOffline(cdp, true)
    async function checkRevision(fallback: string) {
      if (!visit) return setField('#trial-revision', revision ?? fallback.repeat(40))
      assert.equal(await visibleText('[data-visit-label]'), 'Visit ' + receipt!.label)
      assert.equal(await cdp.evaluate('document.querySelector("#trial-revision").readOnly'), true)
      assert.equal(await cdp.evaluate('document.querySelector("#trial-revision").value'), revision)
    }
    assert.equal(await cdp.evaluate('document.querySelector("#trial-mode").value'), '')
    assert.equal(await cdp.evaluate('document.querySelector("#trial-consent").checked'), false)
    await setField('#trial-mode', 'rehearsal')
    if (!visit) await setField('#trial-revision', 'invalid')
    await cdp.evaluate('document.querySelector("#trial-consent").click()')
    if (!visit) {
      await press('Open task cards')
      await waitForText('[data-trial-error]', 'Git revision')
    }
    await checkRevision('a')
    await press('Open task cards')
    const selectGroup = (first: unknown, other: unknown) => cdp.evaluate(`(() => {
      const input = document.querySelector('#trial-group')
      const selection = new DataTransfer()
      for (const report of ${JSON.stringify([first, other])})
        selection.items.add(new File([JSON.stringify(report)], 'private.json'))
      input.files = selection.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    async function scoreTasks(titles: string[], profile: string) {
      let savedSteps
      for (const [index, title] of titles.entries()) {
        await waitForText('[data-trial-task]', title)
        await press('Start task')
        if (profile === 'grower-irrigation-v1') assert.equal(await visibleText('[data-trial-check]'), null)
        assert.equal(await visibleText('[data-trial-checkpoint]'), null)
        await press('Stop timer')
        await waitForText('[data-trial-check]', 'seconds')
        if (title === 'Fence coverage') await waitForText('[data-trial-check]', '16 m unchecked, including 9 m without usable imagery')
        if (profile === 'grower-irrigation-v1') await waitForText('[data-trial-check]', [
          'Neither result authorizes watering', '43.4997 to 49.4997 mm', '48 to 60 mm', '11:13:09.800 UTC', 'ten-minute span',
        ][index]!)
        assert.equal(await cdp.evaluate('document.querySelector("#trial-hints").value'), '')
        await setField('#trial-result', index === 1 ? 'incomplete' : 'completed')
        await setField('#trial-confusion', index === 1 ? 'interpretation' : 'none')
        await setField('#trial-requests', '1')
        await setField('#trial-hints', index === 2 ? '1' : '0')
        await setField('#trial-corrections', '0')
        await checkPage()
        await press('Record task')
        if (index === 1 && profile === 'grower-walkthrough-v1') {
          await waitForText('[data-trial-checkpoint]', 'Download checkpoint')
          const checkpoint = join(trialRoot, 'grower-checkpoint-2.json')
          await saveDownload(checkpoint, 'Download checkpoint')
          const text = readFileSync(checkpoint, 'utf8')
          savedSteps = JSON.parse(text).steps
          assert.equal(savedSteps.length, 2)
          assert.equal(savedSteps[1].result, 'incomplete')
          trialResult(1, [checkpoint], 30000)
          // Reopen the local page in a new document, then disconnect again before import.
          await restoreNetwork()
          assert(await navigate(cdp, observerUrl))
          await waitForText('main', 'Open task cards')
          await setOffline(cdp, true)
          assert.equal(await cdp.evaluate('document.querySelector("#trial-consent").checked'), false)
          await setField('#trial-mode', 'rehearsal')
          await checkRevision('a')
          await cdp.evaluate('document.querySelector("#trial-consent").click()')
          for (const contents of [text.replace('incomplete', 'completed'), text]) {
            await cdp.evaluate(`(() => {
              const transfer = new DataTransfer()
              transfer.items.add(new File([${JSON.stringify(contents)}], 'grower-checkpoint-2.json'))
              document.querySelector('#trial-checkpoint').files = transfer.files
            })()`)
            await press('Open task cards')
            if (contents !== text) await waitForText('[data-trial-error]', 'original checkpoint')
          }
          await waitForText('[data-trial-progress]', '2 of 5 recorded')
        }
      }
      await waitForText('[data-trial-progress]', '5 of 5')
      await setField('#trial-disposition', 'needs-changes')
      await press('Prepare report')
      await waitForText('[data-trial-summary]', '4 completed · 3 without hints · 0 unattempted')
      const path = join(trialRoot, 'grower-walkthrough.json')
      await saveDownload(path, 'Download walkthrough')
      const check = trialResult(0, [path], 30000)
      retain(profile + '.json', readFileSync(path))
      retain('expected/' + profile + '.json', check.stdout)
      if (profile === 'grower-walkthrough-v1') {
        const first = JSON.parse(readFileSync(path, 'utf8'))
        const partial = { ...first, steps: first.steps.slice(0, 2), disposition: 'not-asked' }
        const folder = join(trialRoot, 'sessions')
        mkdirSync(folder)
        copyFileSync(path, join(folder, 'first.json'))
        writeFileSync(join(folder, 'second.json'), JSON.stringify(partial))
        const combined = trialResult(2, [folder, '--group'], 30000)
        await selectGroup(first, partial)
        await waitForText('[data-group-summary]', 'rehearsal · 2 sessions · 1 partial')
        await waitForText('[data-group-summary]', '2 incomplete')
        await waitForText('[data-group-summary]', 'interpretation 2')
        await waitForText('[data-group-outcomes]', 'One or more tasks unfinished · 2')
        const summary = join(trialRoot, 'grower-summary.json')
        await saveDownload(summary, 'Download private summary')
        assert.deepEqual(JSON.parse(readFileSync(summary, 'utf8')), JSON.parse(combined.stdout))
        for (const invalid of [first, { ...partial, mode: 'grower-observed' }, { ...partial, consent: false }]) {
          await selectGroup(first, invalid)
          await waitForText('[data-group-message]', 'Cannot combine')
          assert.equal(await visibleText('[data-group-summary]'), null)
          assert.equal(await cdp.evaluate('document.querySelector("#trial-group").files.length'), 0)
        }
        await selectGroup(first, partial)
        await waitForText('[data-group-summary]', '2 sessions')
        await press('Clear walkthrough summary')
        await waitFor(() => cdp.evaluate('!document.querySelector("[data-group-summary]")'), 5000)
      }
      if (profile === 'grower-ground-v1') copyFileSync(path, observer)
      rmSync(path)
      const report = JSON.parse(check.stdout)
      if (savedSteps) assert.deepEqual(report.steps.slice(0, 2), savedSteps)
      assert.equal(report.profile, profile)
      if (revision) assert.equal(report.revision, revision)
      assert.deepEqual([report.mode, report.disposition, report.completed, report.unassisted, report.fieldAcceptanceVerified],
        ['rehearsal', 'needs-changes', 4, 3, false])
      assert(report.elapsedMs > 0)
      await setField('#trial-disposition', 'undecided')
      await waitFor(() => cdp.evaluate('!document.querySelector("[data-trial-download]")'), 5000)
      await press('Clear session')
      await press('Discard session')
      await waitForText('main', 'Open task cards')
      assert.equal(await cdp.evaluate('document.querySelector("#trial-consent").checked'), false)
      assert.equal(await cdp.evaluate('document.querySelector("#trial-revision").value'), visit ? revision : '')
      assert.equal(await cdp.evaluate('document.querySelector("#trial-checkpoint").files.length'), 0)
      assert.equal(await cdp.evaluate('document.querySelector("#trial-disposition")?.value ?? ""'), '')
      await checkPage()
    }
    await scoreTasks(['Survey evidence', 'Missing coverage', 'Original image', 'Animal observation', 'Water simulation'], 'grower-walkthrough-v1')
    await setField('#trial-profile', 'grower-ground-v1')
    await setField('#trial-mode', 'rehearsal')
    await checkRevision('b')
    await cdp.evaluate('document.querySelector("#trial-consent").click()')
    await press('Open task cards')
    await scoreTasks(['Harvest uncertainty', 'Pest and damage checks', 'Fence inspection', 'Independent herd count', 'Soil at two depths'], 'grower-ground-v1')
    assert.equal(await cdp.evaluate('document.querySelector("#trial-profile").value'), 'grower-walkthrough-v1')
    await setField('#trial-profile', 'grower-review-v2')
    await setField('#trial-mode', 'rehearsal')
    await checkRevision('c')
    await cdp.evaluate('document.querySelector("#trial-consent").click()')
    await press('Open task cards')
    await scoreTasks(['Harvest map', 'Irrigation review', 'Pest discrepancies', 'Fence coverage', 'Herd discrepancies'], 'grower-review-v2')
    await setField('#trial-profile', 'grower-water-v1')
    await setField('#trial-mode', 'rehearsal')
    await checkRevision('d')
    await cdp.evaluate('document.querySelector("#trial-consent").click()')
    await press('Open task cards')
    await scoreTasks(['Dry flight', 'Metered flight', 'Uncovered area', 'Repeat without a grant', 'Landing and shutdown'], 'grower-water-v1')
    await setField('#trial-profile', 'grower-irrigation-v1')
    await setField('#trial-mode', 'rehearsal')
    await checkRevision('e')
    await cdp.evaluate('document.querySelector("#trial-consent").click()')
    await press('Open task cards')
    await scoreTasks(['Water decision', 'Trace the evidence', 'Threshold uncertainty', 'Incomplete profile', 'Later return'], 'grower-irrigation-v1')
    console.log('PASS offline irrigation observer cards, delayed answers, downloaded ratings and native review')
    const privatePage = join(trialRoot, 'observer.html')
    if (!visit) writeFileSync(privatePage, exportObserverPage(), { flag: 'wx' })
    assert(await navigate(cdp, visit ? observerUrl : pathToFileURL(privatePage).href))
    await waitForText('main', 'Compare private walkthroughs')
    const session = (name: string) => JSON.parse(readFileSync(join(trialRoot, 'sessions', name + '.json'), 'utf8'))
    await selectGroup(session('first'), session('second'))
    await waitForText('[data-group-summary]', 'rehearsal · 2 sessions · 1 partial')
    const assisted = session('first'), unaided = session('first')
    for (const step of assisted.steps) step.result = 'completed'
    for (const step of unaided.steps) {
      step.result = 'completed'
      step.hints = 0
    }
    await selectGroup(assisted, unaided)
    await waitForText('[data-group-outcomes]', 'All tasks completed without hints · 1')
    await waitForText('[data-group-outcomes]', 'All tasks completed with at least one hint · 1')
    await waitForText('[data-group-outcomes]', 'One or more tasks unfinished · 0')
    await checkPage()
    console.log('PASS private group summary in both observer sessions, Buddy parity, mixed and duplicate refusal')
    console.log('PASS offline aerial water observer cards, exported ratings and native review')
    console.log('PASS separate offline interpretation cards, downloaded report and native review')
    console.log('PASS offline ground task cards, downloaded report, native review and reset')
    console.log('PASS observer checkpoint download, reload, changed file rejection, offline restore, Buddy review and reset')
  }
  finally {
    rmSync(trialRoot, { recursive: true, force: true })
    await restoreNetwork()
    await setDownloadDirectory(cdp, null)
  }
}
