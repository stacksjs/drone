// Celikkan et al., WeedsGalore (CC BY 4.0). See docs/mapping.md for limits.
import assert from 'node:assert/strict'
import { greenSample } from '../resources/functions/drone/agriculture/green'
import { analyzePests, pestHash, pestRoute } from '../resources/functions/drone/agriculture/pests'
import { checkSampleSupport, colourSupport, fineOffsets, staggerOffsets, missingColour, weightedGreen } from '../resources/functions/drone/mapping/registered-rgb'
import { weedsGalore } from './weedsgalore'

const [, , path, split] = process.argv
assert(path && split && ['train', 'val', 'test'].includes(split) && process.argv.length === 4,
  'Supply the original WeedsGalore ZIP and train, val or test')
const { digest, entry, plane } = await weedsGalore(path)
const frames = entry('splits/' + split + '.txt').toString().trim().split(/\r?\n/).sort()
assert.equal(frames.length, split === 'train' ? 104 : 26)
assert.equal(new Set(frames).size, frames.length)
const defaults = await Bun.file('examples/pests/route.json').json()
assert.deepEqual([defaults.excessGreenDn, defaults.minLossBp, defaults.minZ100, defaults.alertCells], [35, 4000, 150, 6])

// Prefix sums let all 100 origins use the same unrounded source pixels.
function integral(channel: Uint8Array) {
  const sums = new Int32Array(601 * 601)
  for (let y = 0; y < 600; y++) {
    let row = 0
    for (let x = 0; x < 600; x++) {
      row += channel[600 * y + x]!
      sums[(y + 1) * 601 + x + 1] = row + sums[y * 601 + x + 1]!
    }
  }
  return sums
}

function edit(rgb: Uint8Array[], labels: Uint8Array, maize: boolean) {
  const matches = (i: number) => maize ? labels[i] === 1 : labels[i]! >= 2
  const counts = new Uint16Array(64)
  for (let y = 60; y < 540; y++) for (let x = 60; x < 540; x++) {
    if (matches(y * 600 + x)) counts[Math.floor((y - 60) / 60) * 8 + Math.floor((x - 60) / 60)]!++
  }
  const count = Math.max(...counts)
  if (count < 1440) return
  const target = counts.indexOf(count)
  const left = 60 + target % 8 * 60, top = 60 + Math.floor(target / 8) * 60
  const changed = rgb.map(channel => channel.slice())
  for (let y = top; y < top + 60; y++) for (let x = left; x < left + 60; x++) {
    const i = y * 600 + x
    if (!matches(i)) continue
    const grey = Math.round((rgb[0]![i]! + rgb[1]![i]! + rgb[2]![i]!) / 3)
    for (const channel of changed) channel[i] = grey
  }
  return { target, rgb: changed }
}

type Plan = ReturnType<typeof pestRoute>
function samples(plan: Plan, sums: Int32Array[], phase: number) {
  // Retain 59 complete ten-pixel boxes per axis at every offset.
  const ox = phase % 10, oy = Math.floor(phase / 10)
  const raster = new Uint8Array(59 * 59 * 3)
  for (let y = 0; y < 59; y++) for (let x = 0; x < 59; x++) {
    const i = (oy + 10 * y) * 601 + ox + 10 * x
    for (let k = 0; k < 3; k++) {
      const a = sums[k]!
      raster[3 * (59 * y + x) + k] = Math.round((a[i + 6020]! + a[i]! - a[i + 10]! - a[i + 6010]!) / 100)
    }
  }
  const width = 8 * plan.samplesPerSide, size = width * width
  const pixels = Buffer.alloc(size * 4), positions = new Uint32Array(size)
  const shifted = new Int16Array(size), phases = staggerOffsets(plan.samplesPerSide, 1)
  const fine = new Int16Array(size), quarters = new Int16Array(size), weighted = new Float64Array(size)
  const coord = (k: number, offset: number) => (60 - offset + (k + 0.5) * 60 / plan.samplesPerSide) / 10
  for (let y = 0; y < width; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x
    const pos = Math.floor(coord(y, oy)) * 59 + Math.floor(coord(x, ox))
    positions[i] = pos
    pixels.set(raster.subarray(3 * pos, 3 * pos + 3), i * 4)
    pixels[i * 4 + 3] = 1
    dense: for (const dx of fineOffsets) for (const dy of fineOffsets) {
      const j = 3 * (Math.floor(coord(y + dy, oy)) * 59 + Math.floor(coord(x + dx, ox)))
      const r = raster[j]!, g = raster[j + 1]!, b = raster[j + 2]!
      if (greenSample(r, g, b, plan.excessGreenDn) < 0) {
        fine[i] = missingColour
        break dense
      }
      fine[i]! += 2 * g - r - b
    }
    stagger: for (const dx of phases[y % phases.length]!) for (const dy of phases[x % phases.length]!) {
      const j = 3 * (Math.floor(coord(y - dy, oy)) * 59 + Math.floor(coord(x + dx, ox)))
      const r = raster[j]!, g = raster[j + 1]!, b = raster[j + 2]!
      if (greenSample(r, g, b, plan.excessGreenDn) < 0) {
        shifted[i] = missingColour
        break stagger
      }
      shifted[i]! += 2 * g - r - b
    }
    quadrant: for (const dx of [-0.25, 0.25]) for (const dy of [0.25, -0.25]) {
      const u = coord(x + dx, ox), v = coord(y + dy, oy)
      const j = 3 * (Math.floor(v) * 59 + Math.floor(u))
      const r = raster[j]!, g = raster[j + 1]!, b = raster[j + 2]!
      if (greenSample(r, g, b, plan.excessGreenDn) < 0) {
        quarters[i] = missingColour
        weighted[i] = NaN
        break quadrant
      }
      quarters[i]! += 2 * g - r - b
      weighted[i]! += weightedGreen(raster, 59, 3, u, v)
    }
  }
  assert.deepEqual(checkSampleSupport(plan, new Uint8Array(size).fill(1), positions, pixels), [])
  return { pixels, quarters, weighted, fine, shifted }
}

function visit(plan: Plan, sequence: number, phase: number, pixels: Buffer) {
  const visitId = 'v-' + sequence, captureId = 'i-' + sequence, capturedAtMs = 1000 + sequence * 1000
  const calibrationId = 'box-10', registrationId = 'grid-' + phase, errorMm = 1
  const sha256 = pestHash(JSON.stringify([plan.routeSha256, sequence, visitId, captureId, capturedAtMs,
    calibrationId, registrationId, errorMm, pestHash(pixels)]))
  return { sequence, visitId, captureId, capturedAtMs, calibrationId, registrationId, errorMm, sha256, data: pixels.toString('base64') }
}

function counts() {
  return { pairs: 0, flags: 0, unknown: 0, hits: 0, targetUnknown: 0, gain: 0, partial: 0 }
}

const grids = [3, 6].map(samplesPerSide => {
  const route = JSON.stringify({ ...defaults, source: 'benchmark', crop: 'maize', stage: 'test', field: 'unchanged',
    width: 8, height: 8, cellMm: 150, minComparable: 54, samplesPerSide })
  return { route, plan: pestRoute(route), samplesPerSide, unchanged: counts(), maize: counts(), weed: counts() }
})
for (const frame of frames) {
  assert(/^2023-\d\d-\d\d_\d{4}$/.test(frame))
  const day = frame.slice(0, 10)
  const rgb = await Promise.all(['R', 'G', 'B'].map(k => plane(day + '/images/' + frame + '_' + k + '.png', 16)))
  const labels = await plane(day + '/semantics/' + frame + '.png', 8)
  assert(labels.every(value => value <= 5))
  const edits = { maize: edit(rgb, labels, true), weed: edit(rgb, labels, false) }
  for (const grid of grids) {
    const { plan, route } = grid
    function phases(channels: Uint8Array[]) {
      const sums = channels.map(integral)
      return Array.from({ length: 100 }, (_, i) => samples(plan, sums, i))
    }
    const baseline = phases(rgb)
    for (const kind of ['unchanged', 'maize', 'weed'] as const) {
      const change = kind === 'unchanged' ? { target: -1, rgb } : edits[kind]
      if (!change) continue
      const { target } = change
      const observations = target < 0 ? baseline : phases(change.rgb)
      const row = grid[kind]
      for (const [p, first] of baseline.entries()) {
        const base = colourSupport(plan, first.pixels, first.quarters, first.weighted, first.fine, first.shifted)
        const before = visit(plan, 0, p, first.pixels)
        for (const [dx, dy] of [[5, 0], [0, 5], [5, 5]] as const) {
          const q = (p % 10 + dx) % 10 + 10 * ((Math.floor(p / 10) + dy) % 10)
          const next = observations[q]!
          // The gate masks unavailable pixels in place. Never reuse a masked visit.
          const support = colourSupport(plan, Buffer.from(next.pixels), next.quarters, next.weighted, next.fine, next.shifted, base)
          const visits = [before, visit(plan, 1, q, support.pixels)]
          const { report } = analyzePests(route, JSON.stringify({ routeSha256: plan.routeSha256, visits }), 2000)
          assert(!report.treatmentAuthorized && !report.pestVerified)
          const cells = report.timeline[0]!.grid
          row.pairs++
          row.unknown += report.unknownCells
          row.flags += cells.filter(value => value === 1).length
          row.gain += support.gainAmbiguous.size
          row.partial += support.partialGain.size
          if (target >= 0) {
            row.hits += Number(cells[target] === 1)
            row.targetUnknown += Number(cells[target] === -1)
          }
        }
      }
    }
  }
}
for (const grid of grids) assert.equal(grid.unchanged.pairs, frames.length * 300)
console.log(JSON.stringify({ digest, split, frames: frames.length,
  grids: grids.map(({ samplesPerSide, unchanged, maize, weed }) => ({ samplesPerSide, unchanged, maize, weed })) }, null, 2))

// Pin misses and abstentions alongside false flags. Reject a screen that
// appears safer just because it silently masks more of the field.
const expected = new Map([
  // Unchanged unknowns, partial light matches, maize pairs/hits, weed pairs/hits.
  ['train', [[48534, 13, 3300, 2447, 3600, 2051], [12160, 0, 3300, 2462, 3600, 1999]]],
  ['val', [[3540, 7, 600, 142, 600, 30], [0, 0, 600, 50, 600, 15]]],
  ['test', [[21157, 18, 1200, 1167, 1500, 1461], [12800, 0, 1200, 1140, 1500, 1372]]],
])
for (const { unchanged, maize, weed } of grids) {
  assert.equal(unchanged.flags, 0)
  for (const row of [maize, weed]) {
    assert.equal(row.flags, row.hits)
    assert.equal(row.targetUnknown, 0)
  }
}
assert.deepEqual(grids.map(({ unchanged, maize, weed }) => [
  unchanged.unknown, unchanged.partial, maize.pairs, maize.hits, weed.pairs, weed.hits,
]), expected.get(split))
