// Celikkan et al., WeedsGalore (CC BY 4.0). See docs/agriculture.md for the data and limits.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { resolve } from 'node:path'
import { decode } from 'ts-images'
import { greenSample } from '../resources/functions/drone/agriculture/green'
import { pestRoute } from '../resources/functions/drone/agriculture/pests'

assert(process.argv.length === 3 && process.argv[2], 'Supply the original WeedsGalore dataset ZIP')
const archive = resolve(process.argv[2])
const hash = createHash('sha256')
for await (const chunk of createReadStream(archive)) hash.update(chunk)
const digest = hash.digest('hex')
assert.equal(digest, '5d8395c274d990cd8fbfa728445f65c398be2b5d777bd5145eb9ae5ca4d9b68c', 'Expected the pinned GFZ dataset')
const threshold = pestRoute(await Bun.file('examples/pests/route.json').text()).excessGreenDn
assert.equal(threshold, 35)

function entry(name: string) {
  const out = spawnSync('unzip', ['-p', archive, 'weedsgalore-dataset/' + name], { maxBuffer: 2 ** 20 })
  if (out.error) throw out.error
  assert.equal(out.status, 0, name)
  return out.stdout
}

async function plane(path: string, depth: 8 | 16) {
  const bytes = entry(path)
  assert.equal(bytes.readUInt32BE(16), 600)
  assert.equal(bytes.readUInt32BE(20), 600)
  assert.equal(bytes[24], depth)
  assert.equal(bytes[25], 0, 'Expected grayscale')
  const { data, bitDepth, width, height } = await decode(bytes)
  assert(width === 600 && height === 600 && bitDepth === 8 && data.length === 4 * width * height)
  const values = new Uint8Array(width * height)
  for (let i = 0; i < values.length; i++) {
    const j = 4 * i
    assert(data[j] === data[j + 1] && data[j] === data[j + 2] && data[j + 3] === 255)
    values[i] = data[j]!
  }
  return values
}

function counts() {
  const pixels = () => ({ green: 0, below: 0, clipped: 0 })
  return {
    frames: 0, background: pixels(), maize: pixels(), weeds: pixels(),
    blocks: { unknown: 0, belowMajority: 0, majorityGreen: 0 },
    amongMajorityGreen: { mostlyMaize: 0, mostlyWeeds: 0, neither: 0, noMaizeLabel: 0 },
  }
}

const total = counts()
const dates = new Map<string, ReturnType<typeof counts>>()
const frames = entry('splits/test.txt').toString('utf8').trim().split(/\r?\n/).sort()
assert.equal(frames.length, 26)
assert.equal(new Set(frames).size, frames.length)
for (const frame of frames) {
  assert(/^2023-\d\d-\d\d_\d{4}$/.test(frame))
  const day = frame.slice(0, 10)
  const date = dates.get(day) ?? counts()
  dates.set(day, date)
  const image = day + '/images/' + frame
  const r = await plane(image + '_R.png', 16)
  const g = await plane(image + '_G.png', 16)
  const b = await plane(image + '_B.png', 16)
  const labels = await plane(day + '/semantics/' + frame + '.png', 8)
  const groups = [date, total]
  for (const row of groups) row.frames++
  for (let y = 0; y < 600; y += 60) {
    for (let x = 0; x < 600; x += 60) {
      let green = 0, clipped = false, maize = 0, weeds = 0
      for (let v = 0; v < 60; v++) {
        for (let u = 0; u < 60; u++) {
          const i = 600 * (y + v) + x + u
          const label = labels[i]!
          assert(label <= 5)
          const kind = label === 0 ? 'background' : label === 1 ? 'maize' : 'weeds'
          if (label === 1) maize++
          if (label > 1) weeds++
          const sample = greenSample(r[i]!, g[i]!, b[i]!, threshold)
          const key = sample < 0 ? 'clipped' : sample ? 'green' : 'below'
          for (const row of groups) row[kind][key]++
          // Compare nine sample points with all 3,600 reference labels.
          if (u % 20 === 10 && v % 20 === 10) {
            if (sample < 0) clipped = true
            else green += sample
          }
        }
      }
      for (const row of groups) {
        if (clipped) row.blocks.unknown++
        else if (green < 5) row.blocks.belowMajority++
        else {
          row.blocks.majorityGreen++
          const composition = maize > 1800 ? 'mostlyMaize' : weeds > 1800 ? 'mostlyWeeds' : 'neither'
          row.amongMajorityGreen[composition]++
          if (!maize) row.amongMajorityGreen.noMaizeLabel++
        }
      }
    }
  }
}

assert.equal(dates.size, 4)
for (const row of [total, ...dates.values()]) {
  const pixels = [row.maize, row.weeds, row.background].reduce((sum, p) => sum + p.green + p.below + p.clipped, 0)
  assert.equal(pixels, row.frames * 360000)
  const { unknown, belowMajority, majorityGreen } = row.blocks
  assert.equal(unknown + belowMajority + majorityGreen, row.frames * 100)
  const { mostlyMaize, mostlyWeeds, neither } = row.amongMajorityGreen
  assert.equal(mostlyMaize + mostlyWeeds + neither, majorityGreen)
}
// Baseline independently reproduced from raw grayscale planes using FFmpeg.
assert.deepEqual(total, {
  frames: 26,
  background: { green: 617427, below: 8058752, clipped: 0 },
  maize: { green: 162881, below: 23704, clipped: 0 },
  weeds: { green: 338350, below: 158886, clipped: 0 },
  blocks: { unknown: 0, belowMajority: 2527, majorityGreen: 73 },
  amongMajorityGreen: { mostlyMaize: 8, mostlyWeeds: 41, neither: 24, noMaizeLabel: 32 },
})
console.log(JSON.stringify({
  source: 'benchmark', attribution: 'Celikkan et al. (2025), CC BY 4.0',
  url: 'https://doidata.gfz.de/weedsgalore_e_celikkan_2024/',
  method: 'RGB green cover versus reference masks, see docs/agriculture.md',
  dataset: 'WeedsGalore', split: 'test', digest, excessGreenDn: threshold,
  dates: Object.fromEntries(dates), total,
}, null, 2))
