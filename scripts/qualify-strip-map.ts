import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { decode } from 'ts-images'
import { scoutRegisteredMaps } from '../resources/functions/drone/agriculture/pests-export'
import { pestHash } from '../resources/functions/drone/agriculture/pests'
import { registerRgbCampaign, verifyRgbJoins } from '../resources/functions/drone/mapping/registered-rgb'
import { writeCellTrace } from '../resources/functions/drone/mapping/cell-trace'
import { stripReview } from './strip-review'
import { sharedControlPlan } from '../resources/functions/drone/mapping/shared-control'
import type { MarkerLayout } from '../resources/functions/drone/mapping/shared-control'
import { sharedHomeSurvey } from './qualify-farm-optics'
import { planFieldRepeat } from '../resources/functions/drone/agriculture/field-repeat'
import inventory from '../examples/survey-packs.json'
import base from '../examples/pests/route.json'

// A piecewise constant field on a metre lattice. No output centre at 0.5 m
// spacing lies near a colour transition, even after camera pixel sampling.
function field(east: number, south: number, sequence: number) {
  const x = Math.floor(east), y = Math.floor(south)
  if (x < 0 || x >= 250 || y < 0 || y >= 400) return 0x815633
  const radius = sequence * 5
  if (x >= 125 - radius && x < 125 + radius && y >= 150 - radius && y < 150 + radius) return 0xb88845
  if (x % 50 === 0 || y % 100 === 0) return 0xc8ae7a
  if ((x - 158) ** 2 + (y - 203) ** 2 < 240 || (x - 57) ** 2 + (y - 89) ** 2 < 90) return 0xb88845
  return 0x316b2f + ((x % 5) * 6 + Math.floor(y / 20)) * 256
}

function chunk(name: string, data: Buffer) {
  const out = Buffer.alloc(data.length + 12)
  out.writeUInt32BE(data.length)
  out.write(name, 4)
  data.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4)
  return out
}

function photo(west: number, north: number, dx: number, dy: number, sequence: number) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(640)
  header.writeUInt32BE(480, 4)
  header[8] = 8
  header[9] = 2
  const rows = Buffer.alloc(1921 * 480)
  for (let y = 0; y < 480; y++) for (let x = 0; x < 640; x++) {
    const rgb = field(west + (x + .5) * dx, north + (y + .5) * dy, sequence)
    rows.writeUIntBE(rgb, 1921 * y + 1 + x * 3, 3)
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: sequence ? 6 : 1 })), chunk('IEND', Buffer.alloc(0))])
}

export function stripStations(profile: 'seven-loaded' | 'twelve-loaded' = 'seven-loaded') {
  const frames: { bounds: { low: number, high: number }[] }[] = []
  const survey = sharedHomeSurvey(profile, half => frames.push(...half))
  assert.equal(survey.photos, profile === 'seven-loaded' ? 560 : 480)
  assert.equal(frames.length * survey.sites, survey.photos)
  const stations = []
  for (let strip = 0; strip < survey.sites; strip++) for (const { bounds } of frames) {
    const n = bounds[0]!, e = bounds[1]!
    const west = 125 + e.low, north = 400 - (strip + .5) * survey.blockNorthM - n.high
    const dx = (e.high - e.low) / 640, dy = (n.high - n.low) / 480
    const left = Math.ceil(west * 1000) + 500, right = Math.floor((west + 640 * dx) * 1000) - 500
    const top = Math.ceil(north * 1000) + 500, bottom = Math.floor((north + 480 * dy) * 1000) - 500
    stations.push({ west, north, dx, dy, left, right, top, bottom })
  }
  return stations
}

export function stripMarkerPlans(profile: 'seven-loaded' | 'twelve-loaded') {
  const frames = stripStations(profile)
  return (['inside', 'extended'] as const).map(layout => {
    const s = sharedControlPlan(frames, layout).summary
    return { layout, observations: s.observations, positions: s.controls + s.checks,
      outside: s.outsideControls + s.outsideChecks, lostM2: Math.ceil(s.worstMissingM2) }
  })
}

export function timedStripVisit(failed: number) {
  const offsets: number[] = []
  const strips = sharedHomeSurvey('twelve-loaded', frames => offsets.push(...frames.map(frame => frame.offsetMs)))
  const schedule = planFieldRepeat(strips, { swapSeconds: inventory.swapSeconds, reviewSeconds: 60,
    moveMinutes: 3, fieldMinutes: 545, chargedPacks: 25, packSeconds: 720 }, failed)
  assert(schedule.fitsForecast)
  const slots = schedule.attempts.flatMap(attempt => Array.from({ length: attempt.frames }, (_, i) => {
    const slot = attempt.firstSlot + i
    const offsetMs = attempt.startSeconds * 1000 + offsets[slot % offsets.length]!
    assert(offsetMs < attempt.landedSeconds * 1000)
    return { slot, offsetMs, attempt: attempt.attempt, missing: attempt.missing }
  }))
  const received = slots.filter(item => !item.missing)
  assert.equal(received.length, strips.photos)
  for (const [i, item] of received.entries()) {
    assert.equal(item.slot, i)
    if (i) assert(item.offsetMs > received[i - 1]!.offsetMs)
  }
  return { schedule, slots, received }
}

export async function qualifyStripMap(root: string, repeat = false, layout?: MarkerLayout, twelve = false, failed = 0) {
  if (failed && !(twelve && repeat && layout)) throw new Error('Recovery needs a three-visit twelve-site marker survey')
  const timing = failed ? [timedStripVisit(0), timedStripVisit(0), timedStripVisit(failed)] : null
  mkdirSync(root, { mode: 0o700 })
  const route = { ...base, ...(repeat ? { repeatChecks: { minLocations: 200, maxShiftMm: 20, maxDistanceMm: 20000 } } : {}), width: 50, height: 80, cellMm: 5000, samplesPerSide: 10 }
  const text = JSON.stringify(route)
  const routePath = join(root, 'route.json'), campaign = join(root, 'campaign.json')
  writeFileSync(routePath, text)
  const stations = stripStations(twelve ? 'twelve-loaded' : 'seven-loaded')
  const plan = layout ? sharedControlPlan(stations, layout) : undefined
  const visits = Array.from({ length: repeat ? 3 : 1 }, (_, sequence) => {
    const triggers = [], images = []
    let index = sequence * stations.length
    for (const [slot, station] of stations.entries()) {
      const { west, north, dx, dy, left, right, top, bottom } = station
      const timed = timing?.[sequence]!.received[slot]
      const retry = timed?.attempt === 2
      const captureId = (retry ? 'retry-image-' : 'image-') + index, triggerId = (retry ? 'retry-event-' : 'event-') + index
      const png = photo(west, north, dx, dy, sequence)
      writeFileSync(join(root, captureId + '.png'), png)
      // Timestamps only order the fixture. No claim about real shutter cadence.
      const capturedAtMs = 1796000000000 + sequence * 86400000 + (timed?.offsetMs ?? index * 1000)
      index++
      triggers.push({ triggerId, captureId, capturedAtMs, imageSha256: pestHash(png) })
      function mark(a: number, b: number) {
        const eastMm = route.westMm + a, northMm = route.northMm - b
        return { id: 'p-' + eastMm + '-' + northMm, eastMm, northMm, boundMm: 1,
          x: (a / 1000 - west) / dx, y: (b / 1000 - north) / dy }
      }
      const shared = plan?.photos[slot]
      const control = shared ? shared.control.map(p => mark(p.eastMm, p.southMm))
        : [mark(left, top), mark(right, top), mark(right, bottom), mark(left, bottom)]
      const checks = shared ? shared.checks.map(p => mark(p.eastMm, p.southMm)) : []
      if (!shared) {
        for (let a = Math.ceil((left + 1) / 20000) * 20000; a < right; a += 20000)
          for (let b = Math.ceil((top + 1) / 20000) * 20000; b < bottom; b += 20000) checks.push(mark(a, b))
      }
      images.push({ triggerId, captureId, capturedAtMs, registration: { control, checks } })
    }
    return { sequence, visitId: sequence ? 'day-' + sequence : 'field', triggers, images }
  })
  const maxVisitSpanMs = timing ? timing[0]!.schedule.limits.fieldMinutes * 60000 : 600000
  const input = { profile: 'plane-registration-v2', routeSha256: pestHash(text),
    geometry: 'declared-flat-undistorted', independence: 'declared-held-out', calibrationId: 'ideal-strip',
    toleranceMm: 20, maxVisitSpanMs, visits }
  const contents = JSON.stringify(input)
  writeFileSync(campaign, contents)
  const spansMs = visits.map(v => v.images.at(-1)!.capturedAtMs - v.images[0]!.capturedAtMs)
  const recovery = timing && { failed, campaignSha256: pestHash(contents), visits: timing.map(({ schedule, slots }, sequence) => ({
    schedule, frames: slots.map(item => {
      const image = visits[sequence]!.images[item.slot]!
      const id = sequence * stations.length + item.slot
      return { ...item, triggerId: item.missing ? 'event-' + id : image.triggerId, captureId: item.missing ? null : image.captureId }
    }),
  })) }
  if (recovery) {
    writeFileSync(join(root, 'attempts.json'), JSON.stringify(recovery))
    const last = visits[2]!
    const images = last.images.filter(image => !image.captureId.startsWith('retry-'))
    assert.equal(last.triggers.length - images.length, 20)
    for (const [name, invalid] of [
      ['missing', { ...input, visits: [...visits.slice(0, 2), { ...last, images }] }],
      ['overrun', { ...input, maxVisitSpanMs: spansMs[2]! - 1 }],
    ] as const) {
      const path = join(root, name + '.json'), rejected = join(root, name + '-maps')
      writeFileSync(path, JSON.stringify(invalid))
      await assert.rejects(registerRgbCampaign(routePath, path, rejected), /Invalid registered RGB campaign/)
      assert(!existsSync(rejected))
    }
  }
  const maps = join(root, 'maps')
  const receipt = await registerRgbCampaign(routePath, campaign, maps)
  assert.equal(receipt.unknownPixels, 0)
  let winnerCount = 0, expectedEdges = 0
  let firstSelection: Buffer | undefined
  for (const { visitId, sequence } of visits) {
    const raster = await decode(readFileSync(join(maps, visitId + '.png')))
    assert.equal(raster.width, 500)
    assert.equal(raster.height, 800)
    const selected = readFileSync(join(maps, visitId + '.sources16le'))
    if (firstSelection) assert(firstSelection.equals(selected))
    else firstSelection = selected
    const rgba = Buffer.from(raster.data.buffer, raster.data.byteOffset, raster.data.byteLength)
    const winners = new Set<number>()
    for (let i = 0; i < 400000; i++) {
      const rgb = field((i % 500 + .5) / 2, (Math.floor(i / 500) + .5) / 2, sequence)
      assert.equal(rgba.readUInt32BE(i * 4), rgb * 256 + 255)
      const winner = selected.readUInt16LE(i * 2)
      assert(winner >= 1 && winner <= stations.length)
      if (sequence === 0) {
        if (i % 500 && selected.readUInt16LE((i - 1) * 2) !== winner) expectedEdges++
        if (i >= 500 && selected.readUInt16LE((i - 500) * 2) !== winner) expectedEdges++
      }
      winners.add(winner)
    }
    if (!twelve) assert.equal(winners.size, layout === 'inside' ? 559 : layout === 'extended' ? 556 : 560)
    winnerCount += winners.size
  }
  const { joins } = await verifyRgbJoins(maps, receipt.manifestSha256, 'field', 20000)
  assert.equal(receipt.physicalAccuracyVerified, false)
  assert.equal(joins.edges, expectedEdges)
  if (!twelve) assert.equal(joins.edges, layout === 'inside' ? 93560 : layout === 'extended' ? 94670 : 105949)
  assert.equal(joins.beyondReach, 0)
  assert.equal(joins.pairsOverTolerance, 0)
  let scouting
  if (repeat) {
    const output = join(root, 'scout')
    const asOfMs = visits.at(-1)!.images.at(-1)!.capturedAtMs
    const review = await scoutRegisteredMaps(maps, receipt.manifestSha256, asOfMs, output)
    assert.equal(review.currentAlerts, 1)
    assert.equal(review.treatmentAuthorized, false)
    assert.equal(review.pestVerified, false)
    const report = JSON.parse(readFileSync(join(output, 'report.json'), 'utf8'))
    assert.equal(report.crossings.length, 1)
    assert.equal(report.timeline.length, 2)
    assert.equal(report.crossings[0].beforeCells, 4)
    assert.equal(report.crossings[0].afterCells, 16)
    for (const day of [1, 2]) {
      // The baseline is separate. Timeline starts with the first revisit.
      const layer = report.timeline[day - 1]
      assert.equal(layer.visitId, 'day-' + day)
      const grid = layer.grid
      assert.equal(grid.length, 4000)
      for (let i = 0; i < grid.length; i++) {
        const col = i % 50, row = Math.floor(i / 50)
        const changed = col >= 25 - day && col < 25 + day && row >= 30 - day && row < 30 + day
        assert.equal(grid[i], changed ? 1 : 0, 'day ' + day + ', cell ' + i)
      }
    }
    await writeCellTrace(maps, receipt.manifestSha256, 'cell-1474', join(root, 'compare'))
    stripReview(root, [0, report.crossings[0].beforeCells, report.crossings[0].afterCells], stations.length)
    scouting = { asOfMs, manifestSha256: review.manifestSha256, checkedCells: 8000,
      currentAlerts: review.currentAlerts, beforeCells: report.crossings[0].beforeCells, afterCells: report.crossings[0].afterCells,
      pestVerified: review.pestVerified, treatmentAuthorized: review.treatmentAuthorized }
  }
  return { source: 'synthetic', ...(recovery && { failed, attemptSha256: pestHash(JSON.stringify(recovery)), maxVisitSpanMs,
    spansMs, campaignSha256: recovery.campaignSha256 }),
    scouting, images: receipt.images, winners: winnerCount, controlPlan: plan?.summary, checkedPixels: 400000 * visits.length,
    manifestSha256: receipt.manifestSha256, edges: joins.edges, beyondReach: joins.beyondReach,
    pairsOverTolerance: joins.pairsOverTolerance, physicalAccuracyVerified: false }
}

if (import.meta.main) {
  const [, , path, ...options] = process.argv
  const retry = options.indexOf('--recover')
  let failed = 0
  if (retry >= 0) {
    const value = options.splice(retry, 2)[1]
    assert(value && /^([1-9]|1[0-9]|2[0-4])$/.test(value), 'Expected a flight from 1 to 24')
    failed = Number(value)
  }
  const layout = options.find(value => value === 'inside' || value === 'extended')
  const repeat = options.includes('--repeat')
  const twelve = options.includes('--twelve')
  assert(path && options.length === Number(repeat) + Number(!!layout) + Number(twelve),
    'Supply a fresh output directory, optionally --repeat, --twelve and inside or extended')
  console.log(JSON.stringify(await qualifyStripMap(resolve(path), repeat, layout, twelve, failed)))
}
