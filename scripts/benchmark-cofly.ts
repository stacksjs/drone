import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnDetached } from './lib/bounded-spawn'
import { reapProcessGroup } from './reap-process'
import { createReadStream } from 'node:fs'
import { resolve } from 'node:path'
import { decode } from 'ts-images'
import { greenSample } from '../resources/functions/drone/agriculture/green'
import { pestRoute } from '../resources/functions/drone/agriculture/pests'

const digest = '0efd8a573b8b5800524a588cf6e44e9fa9d0bccad01f3d6188417ce65eddf801'
const threshold = pestRoute(await Bun.file('examples/pests/route.json').text()).excessGreenDn
assert(process.argv.length <= 3, 'Usage: bun scripts/benchmark-cofly.ts [directory]')
const directory = resolve(process.argv[2] ?? '.')
const hash = createHash('sha256')
for await (const chunk of createReadStream(resolve(directory, 'cofly.parquet'))) hash.update(chunk)
assert.equal(hash.digest('hex'), digest, 'Expected the pinned AgML CoFly release')

const totals = {
  annotatedWeed: { green: 0, below: 0, clipped: 0 },
  other: { green: 0, below: 0, clipped: 0 },
}
const seen = new Set<string>()
let framesWithGreenWeeds = 0
async function score(row: string) {
  const fields = row.split('|')
  assert.equal(fields.length, 3)
  const [key, photo, labels] = fields
  assert(key && /^[a-f0-9]{64}$/.test(key) && !seen.has(key) && photo && labels)
  seen.add(key)
  const rgb = await decode(Buffer.from(photo, 'base64'))
  const mask = await decode(Buffer.from(labels, 'base64'))
  for (const raster of [rgb, mask]) {
    assert.equal(raster.width, 1280)
    assert.equal(raster.height, 720)
    assert.equal(raster.bitDepth, 8)
    assert.equal(raster.data.length, 1280 * 720 * 4)
  }
  const before = totals.annotatedWeed.green
  const x = rgb.data, m = mask.data
  for (let i = 0; i < x.length; i += 4) {
    const label = m[i]!
    if (label > 3 || label !== m[i + 1] || label !== m[i + 2] || m[i + 3] !== 255 || x[i + 3] !== 255)
      throw new Error('Unexpected CoFly pixel encoding')
    const bucket = label ? totals.annotatedWeed : totals.other
    const sample = greenSample(x[i]!, x[i + 1]!, x[i + 2]!, threshold)
    if (sample === -1) bucket.clipped++
    else if (sample) bucket.green++
    else bucket.below++
  }
  if (before !== totals.annotatedWeed.green) framesWithGreenWeeds++
}

// Keep image and mask together within each Parquet row. No site coordinates
// leave the reader. One thread bounds memory during base64 expansion.
const sql = `SET threads=1;
SELECT CASE WHEN image.path = mask.path THEN sha256(image.path) ELSE 'mismatch' END,
       to_base64(image.bytes), to_base64(mask.bytes) FROM 'cofly.parquet'`
const reader = spawnDetached('duckdb', ['-noheader', '-list', '-c', sql], {
  cwd: directory, stdio: ['ignore', 'pipe', 'inherit'],
})
let timedOut = false
const watchdog = setTimeout(() => {
  timedOut = true
  reapProcessGroup(reader, 'SIGKILL')
}, 10 * 60_000)
try {
  let pending = ''
  assert(reader.stdout, 'Expected duckdb stdout stream')
  for await (const chunk of reader.stdout) {
    const lines = (pending + Buffer.from(chunk).toString('ascii')).split('\n')
    pending = lines.pop()!
    for (const line of lines) await score(line)
  }
  assert(!timedOut, 'duckdb CoFly reader timed out')
  assert.equal(await reader.exited, 0)
  assert.equal(pending, '')
  assert.equal(seen.size, 201)
  const weed = totals.annotatedWeed
  assert.equal(weed.green + weed.below + weed.clipped, 9283986)
  console.log(JSON.stringify({
    source: 'benchmark', dataset: 'CoFly-WeedDB via AgML', digest, excessGreenDn: threshold,
    frames: seen.size, framesWithGreenWeeds, totals,
    annotatedWeedShareOfGreen: weed.green / (weed.green + totals.other.green),
  }, null, 2))
}
finally {
  clearTimeout(watchdog)
  if (reader.exitCode === null && reader.signalCode === null) {
    reapProcessGroup(reader, 'SIGTERM')
    await Promise.race([reader.exited, Bun.sleep(1000)])
  }
  reapProcessGroup(reader, 'SIGKILL')
  await reader.exited
}
