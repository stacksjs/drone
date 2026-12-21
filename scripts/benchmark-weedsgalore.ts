// Celikkan et al., WeedsGalore (CC BY 4.0). See docs/agriculture.md for the data and limits.
import assert from 'node:assert/strict'
import { greenSample } from '../resources/functions/drone/agriculture/green'
import { pestRoute } from '../resources/functions/drone/agriculture/pests'

import { weedsGalore } from './weedsgalore'

assert(process.argv.length === 3 && process.argv[2], 'Supply the original WeedsGalore dataset ZIP')
const { digest, entry, plane } = await weedsGalore(process.argv[2])
const threshold = pestRoute(await Bun.file('examples/pests/route.json').text()).excessGreenDn
assert.equal(threshold, 35)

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
