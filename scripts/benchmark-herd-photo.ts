import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { exportObserverPage } from './export-farm-demo'
import { click, launch, navigate, waitFor } from '@stacksjs/testing/browser'
import { jpegFrame } from '../resources/functions/drone/agriculture/herd-jpeg'
import { photoMarks } from '../resources/functions/drone/agriculture/herd-marks'

// Test transfer of known image positions. No detector or human count is scored.
const base = new URL(process.argv[2]!)
const offline = base.protocol === 'file:' && !base.host && base.pathname.endsWith('/herd.html')
assert(offline || ['localhost', '127.0.0.1'].includes(base.hostname))
const directory = process.argv[3]
const crowded = process.argv[4] === '--crowded'
assert(process.argv.length <= 4 || (process.argv.length === 5 && directory && crowded))
const stem = crowded ? 'DJI_20240322152911_0041_V' : 'DJI_20230809151207_0038_V'
const file = directory ? resolve(directory, stem + '.JPG') : resolve('tests/fixtures/camera/green.jpg')
const bytes = readFileSync(file)
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const photo = { ...jpegFrame(bytes), photoSha256: hash(bytes) }
const { width, height } = photo
function targets(folder: string) {
  if (crowded) {
    assert.equal(photo.photoSha256, '6aed387579be789d877eea775244644a51a4c98347a6bcb0ad065e4fab4fcb7f')
    const labels = readFileSync(join(folder, stem + '.txt'))
    assert.equal(hash(labels), '4f56fbfaa2a54bb4b0aa69eb8a764fc38a6d49077b427088634765933be91019')
    assert.deepEqual([width, height], [5280, 3956])
    const rows = labels.toString().trim().split(/\r?\n/)
    assert.equal(rows.length, 90)
    return rows.map(row => {
      const [category, x, y] = row.split(' ').map(Number)
      assert.equal(category, 0)
      return { x: x! * width, y: y! * height }
    })
  }
  assert.equal(photo.photoSha256, 'f2fcaba4185ca2991cd2795e04bf1a5c48002249c9d4be690b22f9bda9f838fe')
  const xml = readFileSync(join(folder, stem + '.xml'))
  const yolo = readFileSync(join(folder, stem + '.txt'))
  assert.equal(hash(xml), 'ccd22cc0f9fe670a5f024f1ad6d496d4f7396cbb63102980e876793304c05526')
  assert.equal(hash(yolo), '7a1d8a4850dcd51becaf932004c697726c5d81e07b64e6d4094ac7c53a9d0954')
  assert.equal(width, 4000)
  assert.equal(height, 3000)
  const boxes = [...xml.toString().matchAll(/<xmin>([\d.]+)<\/xmin>\s*<ymin>([\d.]+)<\/ymin>\s*<xmax>([\d.]+)<\/xmax>\s*<ymax>([\d.]+)<\/ymax>/g)]
    .map(m => ({ x: (+m[1]! + +m[3]!) / 2, y: (+m[2]! + +m[4]!) / 2 }))
  const centers = yolo.toString().trim().split(/\r?\n/).map(row => row.split(' ').map(Number))
  assert.equal(boxes.length, 14)
  assert.equal(centers.length, boxes.length)
  for (const { x, y } of boxes) {
    const index = centers.findIndex(c => c[0] === 0 && Math.hypot(c[1]! * width - x, c[2]! * height - y) < 0.01)
    assert(index >= 0, 'Annotation formats must agree')
    centers.splice(index, 1)
  }
  return boxes
}
const points = directory ? targets(directory) : [{ x: 101, y: 105 }, { x: 514, y: 365 }]
const scratch = mkdtempSync(join(tmpdir(), 'herd-jpeg-'))
const { cdp, close } = await launch({ shared: false, viewport: { width: 375, height: 844, mobile: true } })
const press = (text: string) => click(cdp, { selector: 'button', text })
const check = (expression: string) => waitFor(() => cdp.evaluate<boolean>(expression), 6000, { label: expression })
const network = (offline: boolean) => cdp.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
const sizeMessage = 'This JPEG is 16,777,217 bytes. The limit is 16,777,216 bytes (16 MiB). Leave this photo unassessed.'
async function open(files: string[], selector = '#herd-jpeg') {
  const { root } = await cdp.send('DOM.getDocument', {}) as { root: { nodeId: number } }
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector }) as { nodeId: number }
  await cdp.send('DOM.setFileInputFiles', { nodeId, files })
}
async function count(n: number) {
  await waitFor(() => cdp.evaluate(`document.querySelector('[data-herd-total]')?.textContent.trim() === '${n} marked'`), 8000, { label: 'Herd count ' + n })
}
try {
  await cdp.send('Network.enable', {})
  if (offline) await network(true)
  assert(await navigate(cdp, offline ? base.href : new URL('/herd', base).href))
  await waitFor(() => cdp.evaluate('!!document.querySelector("#herd-jpeg")'), 5000)
  await network(true)
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: scratch })
  await open([file])
  await count(0)
  assert(await cdp.evaluate('document.body.innerText.includes("Photo only") && !document.body.innerText.includes("North up")'))
  await press('Enlarge')
  await waitFor(() => cdp.evaluate(`document.querySelector('#herd-photo')?.getBoundingClientRect().width >= ${width}`), 5000)
  async function tap(point: { x: number, y: number }) {
    const pos = await cdp.evaluate<{ x: number, y: number }>(`(() => {
      const image = document.querySelector('#herd-photo')
      const pane = image.parentElement.parentElement
      pane.scrollIntoView({block:'center'})
      pane.scrollLeft = image.width * ${point.x / width} - pane.clientWidth / 2
      pane.scrollTop = image.height * ${point.y / height} - pane.clientHeight / 2
      const r = image.getBoundingClientRect()
      return { x: r.left + r.width * ${point.x / width}, y: r.top + r.height * ${point.y / height} }
    })()`)
    for (const type of ['mousePressed', 'mouseReleased'])
      await cdp.send('Input.dispatchMouseEvent', { type, ...pos, button: 'left', clickCount: 1 })
  }
  const first = { x: 40, y: 40 }
  await tap(first)
  await count(1)
  await tap({ x: 53, y: 40 })
  await count(2)
  for (const [i, point] of points.entries()) {
    if (!i) continue
    await tap(point)
    await count(i + 2)
  }
  await cdp.evaluate(`for (const [id, value] of [['observer','benchmark'], ['seconds','0'], ['visibility','partial']])
    document.querySelector('#herd-' + id).value = value`)
  await press('Prepare count')
  await waitFor(() => cdp.evaluate('!!document.querySelector("[data-herd-download]")'), 5000)
  await press('Edit mark')
  assert(await cdp.evaluate('!document.querySelector("[data-herd-download]") && document.querySelector("button[type=submit]").disabled'))
  await tap(first)
  const selected = (index: number) => waitFor(() => cdp.evaluate('document.querySelector("[data-edit-status]")?.textContent.includes("Mark ' + index + ' ·") && !!document.querySelector("[data-edit-ring]")'), 4000)
  await selected(1)
  await press('Next nearby (1/2)')
  await selected(2)
  assert(await cdp.evaluate(`(() => {
    const ring = document.querySelector('[data-edit-ring]').getBoundingClientRect()
    const frame = document.querySelector('#herd-photo').getBoundingClientRect()
    return Math.abs((ring.left + ring.width / 2 - frame.left) * ${width} / frame.width - 53) < 2
      && Math.abs((ring.top + ring.height / 2 - frame.top) * ${height} / frame.height - 40) < 2
      && document.documentElement.scrollWidth <= innerWidth
  })()`))
  await press('Remove mark')
  await count(points.length)
  await press('Edit mark')
  await tap(first)
  await selected(1)
  await press('Move mark')
  await tap(points[1]!)
  await waitFor(() => cdp.evaluate('!!document.querySelector("[data-herd-error]")'), 4000)
  await press('Cancel edit')
  await press('Edit mark')
  await tap(first)
  await selected(1)
  await press('Move mark')
  await tap(points[0]!)
  await count(points.length)
  await press('Prepare count')
  await click(cdp, { selector: 'a', text: 'Download marks' })
  const saved = join(scratch, 'herd-photo-marks.json')
  await waitFor(() => existsSync(saved), 5000)
  const result = photoMarks(photo, JSON.parse(readFileSync(saved, 'utf8')))
  assert.equal(result.visibility, 'partial')
  assert.equal(result.marks.length, points.length)
  const errors = result.marks.map(({ x, y }, i) => Math.hypot(x + 0.5 - points[i]!.x, y + 0.5 - points[i]!.y))
  assert(Math.max(...errors) < 2)
  await press('Clear review')
  await press('Discard this count')
  const oversized = join(scratch, 'oversized.jpg')
  const padded = Buffer.alloc(16777217)
  bytes.copy(padded)
  writeFileSync(oversized, padded)
  await open([oversized])
  await check(`document.querySelector('[data-herd-error]')?.textContent.trim() === '${sizeMessage}'`)
  await check('!document.querySelector("#herd-photo, [data-herd-total], [data-herd-download]")')
  const changed = join(scratch, 'changed.jpg')
  writeFileSync(changed, Buffer.concat([bytes, Buffer.from([0])]))
  await open([changed, saved])
  await waitFor(() => cdp.evaluate('document.querySelector("[data-herd-error]")?.textContent.includes("exact photo")'), 5000)
  await open([file, saved])
  await count(points.length)
  assert(await cdp.evaluate('!document.querySelector("#photo-comparison")'))
  const observer = offline ? pathToFileURL(join(scratch, 'observer.html')) : new URL(process.env.DRONE_TEST_OBSERVER_URL ?? '/trial', base)
  if (offline) writeFileSync(observer, exportObserverPage(), { flag: 'wx' })
  else {
    assert(['localhost', '127.0.0.1'].includes(observer.hostname))
    await network(false)
  }
  assert(await navigate(cdp, observer.href))
  await check('!!document.querySelector("#photo-comparison")')
  await network(true)
  await click(cdp, { selector: '#photo-comparison summary' })
  const second = join(scratch, 'second.json')
  const shifted = [...result.marks.slice(0, -1), { x: 0, y: 0 }]
  writeFileSync(second, JSON.stringify({ ...result, observerId: 'other', marks: shifted }))
  await open([file], '#compare-jpeg')
  await open([saved], '#compare-first')
  await open([saved], '#compare-second')
  await cdp.evaluate('document.querySelector("#compare-radius").value = "0"')
  const submit = () => click(cdp, { selector: '#compare-counts' })
  await submit()
  await check('!!document.querySelector("[data-compare-error]")')
  await open([changed], '#compare-jpeg')
  await open([second], '#compare-second')
  await check('!document.querySelector("[data-compare-error]")')
  await submit()
  await check('!!document.querySelector("[data-compare-error]")')
  await open([file], '#compare-jpeg')
  await submit()
  await check(`document.querySelector("[data-pairs]")?.textContent.includes("${points.length - 1} pairs · 2 marks")`)
  await check(`document.querySelector("#compare-photo")?.viewBox.baseVal.width === ${width} && document.querySelector("#compare-photo image").getBoundingClientRect().height > 0 && !!document.querySelector("[data-partial]")`)
  await check(`document.querySelectorAll("#compare-photo circle").length === ${2 * points.length}`)
  for (const side of ['A', 'B']) {
    await click(cdp, { selector: '#compare-next' })
    await check(`document.querySelector("[data-focus]").textContent.includes("${side} · unpaired") && document.querySelector("#compare-photo").viewBox.baseVal.width === 160`)
  }
  await click(cdp, { selector: '#compare-pair' })
  await check(`document.querySelector("[data-pair-focus]")?.textContent.includes("A mark 1 · B mark 1 · 0.00 px apart · Limit 0 px")`)
  await check('document.querySelectorAll("#compare-photo circle[stroke=white]").length === 2')
  await click(cdp, { selector: '#compare-next' })
  await check('document.querySelector("[data-focus]")?.textContent.includes("A · unpaired")')
  await click(cdp, { selector: 'a', text: 'Download comparison' })
  const comparison = join(scratch, 'herd-photo-comparison.json')
  await waitFor(() => existsSync(comparison), 5000)
  const report = JSON.parse(readFileSync(comparison, 'utf8'))
  assert.equal(report.observerASha256, hash(readFileSync(saved)))
  assert.equal(report.observerBSha256, hash(readFileSync(second)))
  assert.equal(report.observerB.marks.at(-1).x, 0)
  assert.equal(report.paired, points.length - 1)
  assert.equal(report.physicalCountVerified, false)
  const cleared = `!document.querySelector('#compare-photo, [data-pairs], #photo-comparison a[download]')`
  await open([oversized], '#compare-jpeg')
  await check(cleared)
  await submit()
  await check(`document.querySelector('[data-compare-error]')?.textContent.trim() === '${sizeMessage}'`)
  await check(cleared)
  await open([file], '#compare-jpeg')
  await check('!document.querySelector("[data-compare-error]")')
  await submit()
  await check('!!document.querySelector("#compare-photo")')
  await cdp.evaluate('document.querySelector("#compare-radius").dispatchEvent(new Event("input", { bubbles: true }))')
  await check('!document.querySelector("#compare-photo")')
  await press('Clear comparison')
  await check('document.querySelector("#compare-first").files.length === 0')
  assert.deepEqual(cdp.errors, [])
  console.log(JSON.stringify({ ...photo, marks: points.length, maxPixelError: Math.max(...errors), corrected: true, compared: true, resumed: true, changedPhotoRejected: true }))
}
finally {
  await close()
  rmSync(scratch, { recursive: true, force: true })
}
