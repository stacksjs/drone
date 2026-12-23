import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { click, launch, navigate, waitFor } from '@stacksjs/testing/browser'
import { pestHash } from '../resources/functions/drone/agriculture/pests'
import { prepareStillCorrection } from '../resources/functions/drone/payloads/rectify'
import { saveDownload } from './browser-download'
import { exportMarkerReview } from './export-marker-review'
import { markerSheet } from './field-marker-sheet'
import { fullStillFixture } from './qualify-full-still'
import { makeVisit } from './qualify-visit-archive'

assert(process.argv.length === 4, 'Supply compiled CLI and new practice directory')
const root = resolve(process.argv[3]!)
const cli = resolve(process.argv[2]!)
const kit = join(root, 'Practice'), folder = join(kit, 'photos')
const page = join(kit, 'Review.html'), photo = join(folder, 'field-001')
const pair = ['image.png', 'manifest.json'].map(name => join(photo, name))
const notes = join(root, 'Read me.txt')
{
  mkdirSync(root, { mode: 0o700 })
  const correction = prepareStillCorrection(JSON.stringify(fullStillFixture()), true)
  const sheet = markerSheet([607], 1)
  const { frames, path } = await makeVisit(root, 1, 'practice', 255, { correction, paint(data) {
    for (let i = 0; i < 72; i++) data.set(sheet.data.subarray(i * 288, (i + 1) * 288), 4 * ((1484 + i) * 4056 + 1992))
  } })
  const blank = await makeVisit(join(root, 'blank'), 1, 'blank', 220)
  renameSync(join(root, 'blank/photo-0'), join(root, 'photo-1'))
  writeFileSync(path, JSON.stringify({ profile: 'field-6-visit-v1', frames: [
    { ...frames[0], expected: [607] }, { ...blank.frames[0], directory: 'photo-1', expected: [] },
  ] }))
  await exportMarkerReview(path, pestHash(readFileSync(path)), kit)
  assert.deepEqual(readdirSync(kit).sort(), ['Review.html', 'manifest.json', 'photos'])
  assert.deepEqual(readdirSync(photo).sort(), ['image.png', 'manifest.json'])
  writeFileSync(notes, `Synthetic practice only. No farm, camera measurement or flight is represented.
Open Practice/Review.html in Chrome. Select the photos folder and open
the first photo. Tap the small black target in the middle of the white
photo. Tap its centre in the detail view. Our practice field note identifies
this target as 607. Enter that ID and select Add, then Record these marks.
Open the second photo. It is blank. Confirm no markers.
Download the annotations. Reopen the page and resume from your download.
Open the same photo pair again to edit your work.

For a real visit, keep the plan and scanner results away from reviewers.
Only share the HTML and the corresponding corrected image and manifest
pairs. Save progress regularly. Give the final annotations to the operator
for comparison with mapping:marker-visit. These labels cannot register a map.
`)
}

const { cdp, close } = await launch({ shared: false, viewport: { width: 375, height: 812 } })
const wait = (expression: string) => waitFor(() => cdp.evaluate<boolean>(expression), 7000, { label: expression })
async function open(selector: string, files: string[]) {
  await wait('!!document.querySelector("' + selector + '")')
  const { root: node } = await cdp.send('DOM.getDocument', {}) as { root: { nodeId: number } }
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: node.nodeId, selector }) as { nodeId: number }
  await cdp.send('DOM.setFileInputFiles', { nodeId, files })
}
const press = (selector: string) => click(cdp, { selector })
const visit = async () => {
  assert(await navigate(cdp, pathToFileURL(page).href))
  await wait('!!document.querySelector("#pair")')
}
try {
  await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: root })
  await visit()
  await open('#pair', [pair[0]!])
  await wait('!!document.querySelector("[role=alert]")')
  await open('#folder', [folder])
  await wait('document.querySelector("#next")?.textContent.includes("2 remaining")')
  await press('#next')
  await wait('document.querySelector("#full")?.naturalWidth === 4056')
  await press('#full')
  await wait('document.querySelector("#detail")?.naturalWidth === 384')
  // The overview tap is rounded to a device pixel. Tap the visible square
  // in the enlarged synthetic crop, which can be off-centre by several pixels.
  const position = await cdp.evaluate<{ x: number, y: number }>(`(() => {
    const image = document.querySelector('#detail')
    image.scrollIntoView({ block: 'center' })
    const box = image.getBoundingClientRect()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 384
    const ctx = canvas.getContext('2d')
    ctx.drawImage(image, 0, 0)
    const pixels = ctx.getImageData(0,0,384,384).data
    let left = 384, right = 0, top = 384, bottom = 0
    for (let y = 0; y < 384; y++) for (let x = 0; x < 384; x++) {
      if (pixels[4 * (384 * y + x)] > 80) continue
      left = Math.min(left, x); right = Math.max(right, x + 1)
      top = Math.min(top, y); bottom = Math.max(bottom, y + 1)
    }
    if (right - left !== 192 || bottom - top !== 192) throw Error('Incomplete practice target')
    return { x: Math.round(box.left + box.width * (left + right) / 768),
      y: Math.round(box.top + box.height * (top + bottom) / 768) }
  })()`)
  for (const type of ['mousePressed', 'mouseReleased'])
    await cdp.send('Input.dispatchMouseEvent', { type, ...position, button: 'left', clickCount: 1 })
  await wait('document.querySelector("#add")?.disabled === false')
  const before = await cdp.evaluate('document.querySelector("#position").textContent')
  await press('#west')
  await wait('document.querySelector("#position").textContent !== ' + JSON.stringify(before))
  await press('#east')
  await wait('document.querySelector("#position").textContent === ' + JSON.stringify(before))
  await press('#code')
  await cdp.send('Input.insertText', { text: '607' })
  await press('#add')
  await wait('document.querySelector("#marks")?.textContent.includes("1 mark")')
  await press('#record')
  await wait('document.querySelector("#next")?.textContent.includes("1 remaining")')
  await press('#next')
  await wait('document.querySelector("#full")?.naturalWidth === 4056')
  await press('#record')
  await wait('!!document.querySelector("#save")')
  const saved = join(root, 'annotations.json')
  await saveDownload(cdp, saved, { selector: '#save' }, 7000)
  const plan = join(root, 'plan.json')
  const run = spawnSync(cli, ['mapping:marker-visit', plan, pestHash(readFileSync(plan)), join(root, 'score'), '--annotations', saved],
    { encoding: 'utf8', timeout: 120000 })
  assert.equal(run.status, 0, run.stderr + run.stdout)
  assert.equal(JSON.parse(run.stdout).comparison.matches, 1)
  await visit()
  await open('#resume', [saved])
  await wait('!!document.querySelector("#save")')
  await open('#folder', [folder])
  await wait('document.body.innerText.includes("already recorded")')
  await open('#pair', pair)
  await wait('document.querySelector("#marks")?.textContent.includes("1 mark")')
  await wait('!document.querySelector("#save")')
  await press('#unknown')
  await press('#unknown')
  await wait('document.querySelector("#count")?.textContent.includes("1 unsure")')
  assert(await cdp.evaluate('document.documentElement.scrollWidth <= innerWidth'))
  console.log(run.stdout)
}
catch (error) {
  console.error(await cdp.evaluate('document.body.innerText.slice(0,500)'))
  throw error
}
finally { await close() }
