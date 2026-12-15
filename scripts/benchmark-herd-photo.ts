import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { click, launch, navigate, waitFor } from '@stacksjs/testing/browser'
import { jpegFrame } from '../resources/functions/drone/agriculture/herd-jpeg'
import { photoMarks } from '../resources/functions/drone/agriculture/herd-marks'

// Test transfer of known image positions. No detector or human count is scored.
const base = new URL(process.argv[2]!)
assert(['localhost', '127.0.0.1'].includes(base.hostname))
const directory = process.argv[3]
const stem = 'DJI_20230809151207_0038_V'
const file = directory ? resolve(directory, stem + '.JPG') : resolve('tests/fixtures/camera/green.jpg')
const bytes = readFileSync(file)
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const photo = { ...jpegFrame(bytes), photoSha256: hash(bytes) }
const { width, height } = photo
function targets(folder: string) {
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
async function open(files: string[]) {
  const { root } = await cdp.send('DOM.getDocument', {}) as { root: { nodeId: number } }
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#herd-jpeg' }) as { nodeId: number }
  await cdp.send('DOM.setFileInputFiles', { nodeId, files })
}
async function count(n: number) {
  await waitFor(() => cdp.evaluate(`document.querySelector('[data-herd-total]')?.textContent.trim() === '${n} marked'`), 8000, { label: 'Herd count ' + n })
}
try {
  assert(await navigate(cdp, new URL('/herd', base).href))
  await waitFor(() => cdp.evaluate('!!document.querySelector("#herd-jpeg")'), 5000)
  await cdp.send('Network.enable', {})
  await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: scratch })
  await open([file])
  await count(0)
  assert(await cdp.evaluate('document.body.innerText.includes("Photo only") && !document.body.innerText.includes("North up")'))
  await press('Enlarge')
  await waitFor(() => cdp.evaluate(`document.querySelector('#herd-photo')?.getBoundingClientRect().width >= ${width}`), 5000)
  for (const [i, point] of points.entries()) {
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
    await count(i + 1)
  }
  await cdp.evaluate(`for (const [id, value] of [['observer','benchmark'], ['seconds','0'], ['visibility','partial']])
    document.querySelector('#herd-' + id).value = value`)
  await press('Prepare count')
  await waitFor(() => cdp.evaluate('!!document.querySelector("[data-herd-download]")'), 5000)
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
  const changed = join(scratch, 'changed.jpg')
  writeFileSync(changed, Buffer.concat([bytes, Buffer.from([0])]))
  await open([changed, saved])
  await waitFor(() => cdp.evaluate('document.querySelector("[data-herd-error]")?.textContent.includes("exact photo")'), 5000)
  await open([file, saved])
  await count(points.length)
  assert.deepEqual(cdp.errors, [])
  console.log(JSON.stringify({ ...photo, marks: points.length, maxPixelError: Math.max(...errors), resumed: true, changedPhotoRejected: true }))
}
finally {
  await close()
  rmSync(scratch, { recursive: true, force: true })
}
