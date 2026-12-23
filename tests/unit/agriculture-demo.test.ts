import surveyModel from '../../examples/survey-74wh.json'
import { markerCosts, modeledPackSeconds, priceSiteVisits, siteShortfalls } from '../../resources/functions/drone/agriculture/demo-site-costs'
import { expect, test } from 'bun:test'
import { Buffer } from 'node:buffer'
import { decode } from 'ts-images'
import { maizeReview, maizeDates } from '../../resources/functions/drone/agriculture/demo-maize-review'
import { alignmentReview } from '../../resources/functions/drone/agriculture/demo-alignment'
import { partnerReview, prompts } from '../../resources/functions/drone/agriculture/demo-review'
import { advanceDemo, chapters, compareQuotes, depthReplay, duration, farmForecasts, fenceWalk, firstStripStep, harvestReveal, lastWaterStep, waterFrames, pestVisits, shortWalk, spreadingLoss, startDemo } from '../../resources/functions/drone/agriculture/demo'
import seed from '../../resources/functions/drone/agriculture/demo-seed.json'
import { defaultPrices, demoLedger, plotComparison, priceSeasons, sharingReport } from '../../resources/functions/drone/agriculture/demo-costs'
import { calculateFarmCosts } from '../../resources/functions/drone/agriculture/cost-ledger'
import { compareFarmCosts } from '../../resources/functions/drone/agriculture/costs'
import { createSurveyCampaign } from '../../resources/functions/drone/mapping/planner'
import { farmDetailPlot } from '../../scripts/qualify-farm-optics'
import series from '../../examples/survey-series.json'
import { edgeRehearsal, mapRehearsal, seedFarmWorkflows } from '../../scripts/seed-farm-demo'

test('the saved map and overlap frames match the simulated sorties', async () => {
  expect(await mapRehearsal()).toEqual(seed.rehearsal)
}, 30000)

test('the saved perimeter rows match both complete simulated sweeps', () => {
  expect(edgeRehearsal()).toEqual(seed.perimeter)
}, 30000)

test('presentation matches all eight synthetic workflows with the dry run as default', async () => {
  const { rehearsal: _rehearsal, perimeter: _perimeter, ...workflows } = seed
  expect<unknown>(await seedFarmWorkflows()).toEqual(workflows)
  expect(seed.water.emitted).toBe(0)
  expect(seed.roots.sites.map(site => site.decision)).toEqual(['review-irrigation', 'below-trigger', 'recheck', 'unavailable'])
  expect(seed.harvest.map(plot => plot.decision)).toEqual(['ready', 'hold', 'unknown', 'unknown'])
  expect(chapters.map(scene => scene.tiles.length)).toEqual([5, 4, 4, 96, 640, 8, 112, 3])
  for (const scene of chapters)
    expect(scene.tiles.every(t => t.fill && t.x >= 0 && t.y >= 0 && t.x + t.w <= 600 && t.y + t.h <= 360)).toBe(true)
}, 30000)

test('the partner comparison exposes a strip missed between fully covered grid samples', () => {
  expect(seed.perimeter.map(s => [s.heading, s.flights, s.captures, s.multiple, s.edge.missing, s.edge.single, s.edge.multiple]))
    .toEqual([[0, 3, 154, 2560, 67, 2, 187], [90, 3, 160, 2560, 0, 0, 256]])
  const complete = '2'.repeat(32)
  const side = '2'.repeat(14) + '1' + '0'.repeat(17)
  expect(seed.perimeter[0]!.rows).toEqual([complete, complete, side, '0'.repeat(32), '0'.repeat(18) + '1' + '2'.repeat(13), complete, complete, complete])
  expect(seed.perimeter[1]!.rows).toEqual(Array(8).fill(complete))
})

test('partner photo coverage colours agree with cumulative simulated capture counts', async () => {
  const { direction, planned, frames } = seed.rehearsal
  expect([direction, planned]).toEqual([165, 148])
  expect(frames.map(frame => [frame.added, frame.captures, frame.missing, frame.single, frame.multiple]))
    .toEqual([[85, 85, 146, 42, 3908], [62, 147, 0, 0, 4096]])
  for (const frame of frames) {
    const png = (url: string) => decode(Buffer.from(url.split(',')[1]!, 'base64'))
    const photo = await png(frame.image)
    const overlap = await png(frame.overlap)
    expect([photo.width, photo.height, overlap.width, overlap.height]).toEqual([64, 64, 64, 64])
    let missing = 0, single = 0, multiple = 0
    for (let i = 0; i < overlap.data.length; i += 4) {
      const color = overlap.data.slice(i, i + 4).join(',')
      if (color === '253,138,115,255') missing++
      else if (color === '255,209,120,255') single++
      else if (color === '85,186,151,255') multiple++
      else throw new Error('Unexpected overlap colour')
      if ((photo.data[i + 3] === 0) !== (color === '253,138,115,255'))
        throw new Error('Unseen cell does not match photo transparency')
    }
    expect([missing, single, multiple]).toEqual([frame.missing, frame.single, frame.multiple])
  }
})

test('independent samples challenge both calls without resolving unknown plots', () => {
  expect(seed.harvest.map(plot => plot.check)).toEqual(['absent', 'present', 'present', 'unchecked'])
  expect(harvestReveal.tiles.map(t => t.label)).toEqual(['01 · 72 / 71', '02 · 67 / 68', '03 · 66.5 / 67.5', '04 · No data'])
  expect(harvestReveal.tiles.map(t => t.fill)).toEqual(['#ffd178', '#ffd178', '#aec0bf', '#aec0bf'])
  expect(harvestReveal.tiles.map(t => [t.x, t.y])).toEqual(chapters[2]!.tiles.map(t => [t.x, t.y]))
})

test('soybean playback reveals the crossing only on the second visit and marks actual inspection cells', () => {
  expect(pestVisits.map(v => v.metric)).toEqual(['2 patches, 0 alerts', '2 patches, 1 alert'])
  expect(pestVisits.map(v => v.tiles.flatMap((t, i) => t.label ? [[i, t.label]] : [])))
    .toEqual([[[26, 'A'], [68, 'B']], [[39, 'A'], [68, 'B']]])
  expect(pestVisits.map(v => v.tiles.filter(t => t.fill === '#ffd178').length)).toEqual([4, 10])
  expect(pestVisits[0]!.detail).toContain('3 m²')
  expect(pestVisits[1]!.detail).toContain('3 to 8 m²')
  expect(pestVisits[1]!.action).toContain('A')
})

test('the spreading loss demonstration shows uncertainty when the alert disappears', () => {
  const [prior, next] = spreadingLoss
  expect(prior!.metric).toBe('29 m² flagged, 1 alert')
  expect(next!.metric).toBe('30 m² unknown, 0 alerts')
  expect(prior!.tiles.filter(t => t.fill === '#ffd178')).toHaveLength(29)
  expect(next!.tiles.filter(t => t.fill === '#aec0bf')).toHaveLength(30)
  expect(next!.tiles.filter(t => t.fill === '#ffd178')).toHaveLength(0)
  expect(next!.action).toContain('Check the grey cells')
})

test('pause, scene repetition and tour completion preserve the chosen mode', () => {
  const idle = startDemo()
  expect(advanceDemo(idle, 1, false)).toBe(idle)
  const scene = { ...startDemo(3, false, true), tick: duration - 1 }
  expect(advanceDemo(scene, 4, false)).toEqual({ ...scene, tick: duration, playing: false })
  expect(advanceDemo(scene, 4, true)).toEqual(startDemo(3, false, true))
  let p = startDemo(0, true, true)
  for (let i = 0; i < duration * chapters.length / 2 - 1; i++) p = advanceDemo(p, 2, false)
  expect(advanceDemo(p, 2, true)).toEqual(startDemo(0, true, true))
  expect(advanceDemo(p, 2, false)).toEqual({ ...startDemo(7), tick: duration })
})

test('season changes repeat failed work but charge equipment and seasonal overhead once', () => {
  const scenarios = priceSeasons('1100', '0', '300')!
  expect(defaultPrices).toEqual(['1100.00', '0.00', '300.00'])
  expect(scenarios.map(s => s.hectares)).toEqual([10, 20, 30, 40, 50, 60, 70])
  for (const scenario of scenarios) {
    const jobs = scenario.jobs
    const one = scenario.options.find(o => o.name === 'one')!
    const service = scenario.options.find(o => o.name === 'service')!
    expect(one.retries).toBe(jobs)
    expect(one.first).toBe(110000 + 5000 + jobs * 8100)
    expect(service.first).toBe(jobs * 30800)
    expect(scenario.cashCeiling).toBe(jobs * 22700 - 5000)
    expect(scenario.ceiling).toBe(scenario.cashCeiling! * 4)
    expect(scenario.hectares).toBe(10 * jobs)
  }
})

test('shared prices apply once and an odd service cent survives the parcel split', () => {
  const priced = priceSeasons('1016.86', '192.50', '300.01')!
  for (const { jobs, options } of priced) {
    const report = compareFarmCosts(demoLedger(jobs, 101686, 19250, 30001))
    expect(report.evidence).toBe('synthetic')
    expect(report.results.map(r => r.purchaseCents)).toEqual([120936, 222622, 0])
    expect(options.map(o => o.first)).toEqual([120936 + 5000 + jobs * 8100, 222622 + 8000 + jobs * 4950, jobs * 30801])
    expect(options.map(o => o.perHa)).toEqual(report.results.map(r => r.centsPerAcceptedUnit!))
  }
})

test('the first cheaper visit excludes ties even when the displayed per-hectare rates match', () => {
  expect(compareQuotes('708', '0', '300')![0]!.detail).toContain('tie')
  expect(compareQuotes('707.99', '0', '300')![0]!.detail).toContain('One drone costs least')
  expect(compareQuotes('708.01', '0', '300')![0]!.detail).toContain('Service costs least')
  expect(compareQuotes('177', '0', '300')![0]!.action).toContain('matches the service')
  expect(priceSeasons('1100', '0', '0')!.every(row => row.ceiling === null && row.cashCeiling === null)).toBe(true)
  expect(compareQuotes('0', '0', '300')).toBeNull()
  for (const invalid of ['', ' ', '-1', '1.000', '01', '1e3', '2,00', '100000', 'Infinity']) {
    expect(compareQuotes(invalid, '0', '300')).toBeNull()
    expect(compareQuotes('1', invalid, '300')).toBeNull()
    expect(compareQuotes('1', '0', invalid)).toBeNull()
  }
})

test('the survey replay keeps minimum charge separate from the final telemetry reading', () => {
  const [first, second] = seed.flights
  expect(first).toMatchObject({ supported: 527, planned: 528, lanes: 16, minimum: 48 })
  expect(second).toMatchObject({ supported: 192, planned: 192, lanes: 8, minimum: 79 })
  for (const flight of seed.flights) {
    expect(flight.samples).toHaveLength(501)
    expect(flight.samples[0]!.slice(2)).toEqual([100, 'MISSION'])
    expect(flight.samples.some(row => row[3] === 'RTL')).toBeTrue()
  }
  expect(second!.samples.at(-1)!.slice(2)).toEqual([83, 'LANDED'])
})

test('the recorded stop requests separate modeled landing, coverage and closure', () => {
  const runs = seed.water.runs
  expect(runs.map(run => run.name)).toEqual(['Dry run', 'Metered water', 'Failed shutoff'])
  expect(runs.map(run => run.verified)).toEqual([true, true, false])
  expect(runs.map(run => run.grid.flatMap((value, i) => value & 2 ? [i] : []))).toEqual([[], [], [43, 44, 51, 52]])
  expect(runs[1]!.grid.filter((value, i) => value === 1 && seed.water.grid[i] === 2)).toHaveLength(2)
  expect(runs.map(run => run.excludedMl)).toEqual([0, 0, 3.848])
  expect(runs.map(run => run.emittedMl)).toEqual([0, 33.088, 61.63])
  expect(runs.map(run => run.tail.at(-1))).toEqual([[0, 0], [0.014, 0], [43.67, 2.124]])
  expect(runs[1]).toMatchObject({ covered: 2.65, missed: 24.87 })
  for (const run of runs) {
    expect(run.tail[0]![0]).toBe(0)
    expect(run.tail.length).toBe(1 + (run.endMs - run.stopMs) / 20)
    expect(run.tail.every(([amount], i) => !i || amount! >= run.tail[i - 1]![0]!)).toBe(true)
  }
})

test('partner debrief separates uncertain answers from mistakes and keeps local prices private', () => {
  expect(chapters.map(c => c.tab)).toEqual(prompts.map(p => p.scene))
  expect(partnerReview([1])).toBeNull()
  expect(partnerReview([1, 0, 1, 0, 1, 0, 0, 1])?.summary).toBe('0 topics to revisit')
  const report = partnerReview([1, 0, 1, 1, 1, 0, 2, 0])!
  expect(report.summary).toBe('3 topics to revisit')
  expect(report.revisit.map(item => item.index)).toEqual([3, 6, 7])
  expect(partnerReview(prompts.map(p => p.key))?.revisit).toEqual([])
  expect(chapters.map(c => c.tab)).toEqual(partnerReview(prompts.map(() => 2))!.revisit.map(item => item.scene))
  const exported = JSON.parse(decodeURIComponent(report.download.split(',')[1]!))
  expect(Object.keys(exported)).toEqual(['format', 'evidence', 'rows'])
  expect(exported.rows[3]).toMatchObject({ scene: 'Pests', answer: 'Insects caused the loss', result: 'Discuss' })
  expect(exported.rows[6]).toMatchObject({ scene: 'Dry run', answer: 'Unsure', result: 'Unsure' })
  expect(exported.rows[7].result).toBe('Discuss')
  expect(() => partnerReview(Array(8).fill(-1))).toThrow()
})

test('the sharing forecast changes one bid and withholds its comparison until coverage recovers', () => {
  const [first, missed, returned] = farmForecasts.find(row => row.detailMm === 25)!.stages
  expect(first!.tiles.map(row => row.label)).toEqual([
    'Shared S500   $792.34', 'Shared X500, list   $797.10', 'Shared X500, dealer   $857.10',
    'Four X500s   $2111.39', 'Service   $832.00',
  ])
  for (const stage of [missed!, returned!])
    expect(stage.tiles.filter((_, i) => i !== 1)).toEqual(first!.tiles.filter((_, i) => i !== 1))
  expect(missed!.tiles[1]).toMatchObject({ w: 0, label: 'Shared X500, list   Incomplete' })
  expect(first!.action).toContain('$1921.60 versus $832.00')
  expect(returned!.action).toContain('$1963.60 versus $832.00')
  expect(missed!.action).not.toContain('$')
  expect(returned!.tiles[1]!.label).toContain('$839.10')
  expect(returned!.tiles[1]!.w).toBeGreaterThan(returned!.tiles[4]!.w)
  expect(first!.tiles[1]!.w).toBeLessThan(first!.tiles[4]!.w)
})

test('shared forecast prices four full visits and keeps each correction separate from a complete remap', () => {
  expect(() => sharingReport('planned', 0)).toThrow('Unknown mapping detail')
  for (const { detailMm, stages, remaps } of farmForecasts) {
    const { lanes } = seed.capacity.detail.find(row => row.detailMm === detailMm)!
    for (const [index, stage] of (['planned', 'missed', 'returned'] as const).entries()) {
      const report = sharingReport(stage, detailMm)
      const fleet = report.results.find(row => row.name === 'shared-x500')!
      const retries = stage === 'returned' ? 2 : 1
      const minutes = 4 * lanes.minutes + retries * 60
      const operating = 15000 + 4 * 2000 + retries * 1800 + minutes * 40
      const purchase = 133239 + (lanes.packs - 2) * 6000
      expect(fleet).toMatchObject({ crewMinutes: minutes, retries, operatingCents: operating,
        purchaseCents: purchase, firstSeasonCents: purchase + operating, seasonalCents: Math.round(purchase / 4 + operating) })
      expect(report.results.filter(row => row.name !== fleet.name)).toEqual(sharingReport(stage).results.filter(row => row.name !== fleet.name))
      const limit = report.purchaseLimits.find(row => row.fleet === fleet.name)
      const scene = stages[index]!
      const remap = remaps[index]!
      expect(calculateFarmCosts(decodeURIComponent(scene.csv.split(',')[1]!))).toEqual(report)
      const full = calculateFarmCosts(decodeURIComponent(remap.csv.split(',')[1]!))
      const extra = retries * (lanes.minutes - 60)
      expect(full.results.find(row => row.name === fleet.name)).toEqual({
        ...fleet, crewMinutes: minutes + extra, operatingCents: operating + extra * 40,
        firstSeasonCents: fleet.firstSeasonCents + extra * 40, seasonalCents: fleet.seasonalCents + extra * 40,
        laborCents: (minutes + extra) * 40,
        centsPerAcceptedUnit: Math.round((purchase / 4 + operating + extra * 40) / (fleet.accepted / 10000)),
      })
      expect(full.results.filter(row => row.name !== fleet.name)).toEqual(report.results.filter(row => row.name !== fleet.name))
      expect(full.purchaseLimits.some(row => row.fleet === fleet.name)).toBe(stage !== 'missed')
      expect(remap.filename).toBe('four-farms-' + detailMm + 'mm-remap-' + stage + '.csv')
      expect(scene.filename).toBe('four-farms-' + detailMm + 'mm-correction-' + stage + '.csv')
      if (stage === 'missed') expect(remap.metric + remap.detail + remap.action).not.toContain('$')
      else expect(remap.metric).toContain(((fleet.seasonalCents + extra * 40) / 100).toFixed(2))
      if (stage === 'missed') {
        expect(limit).toBeUndefined()
        expect(scene.metric + scene.detail + scene.action).not.toContain('$')
      }
      else {
        expect(limit?.seasonalMaxEachCents).toBeNull()
        expect(scene.action).toContain('Even free equipment')
        expect(scene.action.includes('Disk capture is too slow')).toBe(detailMm === 10)
        expect(scene.metric).toContain((fleet.seasonalCents / 100).toFixed(2))
        expect(scene.detail).toContain((fleet.firstSeasonCents / 100).toFixed(2))
      }
    }
  }
})

test('both survey runs reveal a local horizontal miss despite a low horizontal RMSE', () => {
  for (const index of [0, 1]) {
    const result = alignmentReview(index)
    expect(result.horizontal).toBe(index ? '7.42 cm' : '7.35 cm')
    expect(result.vertical).toBe(index ? '11.06 cm' : '10.75 cm')
    expect(result.rows.map(row => row.exceeded)).toEqual([true, false, false, true])
    expect(result.rows.filter(row => row.width > 50).map(row => row.label)).toEqual(['Target 3 · Horizontal', 'Target 4 · Elevation'])
    expect(result.rows.every(row => row.width >= 0 && row.width <= 100)).toBe(true)
    expect(result.misses).toBe(2)
  }
})

test('maize review keeps the denominator and zero maize subset distinct on every date', () => {
  const rows = maizeDates.map(day => maizeReview(day))
  expect(rows.map(r => [r.images, r.blocks, r.green, ...r.groups.map(g => g.count), r.absent])).toEqual([
    [26, 2600, 73, 8, 41, 24, 32],
    [8, 800, 3, 0, 0, 3, 2],
    [8, 800, 1, 0, 0, 1, 1],
    [8, 800, 15, 0, 4, 11, 1],
    [2, 200, 54, 8, 37, 9, 28],
  ])
  for (const row of rows) {
    expect(row.groups.reduce((sum, g) => sum + g.count, 0)).toBe(row.green)
    expect(row.groups.reduce((sum, g) => sum + g.width, 0)).toBeCloseTo(100)
  }
})

test('midpoint lanes bound rectangular work at every sampled heading and detail level', () => {
  for (const { detailMm, lanes } of seed.capacity.detail) {
    const width = 480 * detailMm / 1000 / Math.SQRT2 * .4
    expect(lanes.spacingCm).toBe(Math.ceil(width * 100))
    expect(lanes.minimumLaneM).toBe(Math.floor(10000000 / lanes.spacingCm))
    expect(lanes.ceilingM2).toBe(Math.ceil(3468 * lanes.spacingCm / 100))
    expect(lanes.exceedsWindow).toBe(true)
    expect(lanes.packs).toBe(Math.ceil(lanes.minimumLaneM / 454.2))
    expect(lanes.minutes).toBe(Math.ceil((lanes.minimumLaneM / .6 + lanes.packs * 200 - 180) / 60))
    expect(lanes.seasonalCents).toBe(Math.round((133239 + 6000 * (lanes.packs - 2)) / 4 + 24800 + lanes.minutes * 200))
    for (let headingDeg = -165; headingDeg <= 180; headingDeg += 15) {
      const plot = farmDetailPlot(detailMm, headingDeg)
      const blocked = lanes.maxStationMs < lanes.cycleMs
      expect(blocked).toBe(detailMm === 10)
      if (blocked) expect(() => createSurveyCampaign(plot, series)).toThrow('capture cycle incompatible')
      const plan = createSurveyCampaign(plot)
      if (!blocked) expect(createSurveyCampaign(plot, series).lanes).toEqual(plan.lanes)
      const travel = plan.lanes.reduce((sum, lane) => sum + lane.lengthM, 0)
      const angle = headingDeg * Math.PI / 180
      const strip = (18 * Math.abs(Math.sin(angle)) + 10 * Math.abs(Math.cos(angle))) / plan.lanes.length
      expect(strip).toBeLessThanOrEqual(width)
      expect(travel * strip + 1e-8).toBeGreaterThanOrEqual(plan.areaM2)
    }
  }
}, 30000)

test('keep the ten hectare cost assumption separate from modeled mapping capacity', () => {
  const { transfers, dense, detail, joins, recovery, ...baseline } = seed.capacity
  expect(recovery.swapSeconds).toBe(180)
  expect(recovery.simulatorBlockers.length).toBeGreaterThan(0)
  expect(recovery.halves).toEqual(Array(2).fill({ photos: 20, flights: [{ seconds: 697 }] }))
  expect(joins).toMatchObject({ lengthM: 1900, minViews: 6 })
  expect(joins.frames).toHaveLength(29)
  expect(joins.frames.filter(frame => frame.metres === '5.91').map(f => f.flight)).toEqual([1, 4, 26, 27])
  expect(joins.frames.filter(frame => frame.metres === '130.91')).toHaveLength(24)
  expect(joins.frames[0]).toEqual({ flight: 0, metres: '0.00', path: '' })
  // Seven full returns leave range unused in the window. Eight flights
  // reach the time cap after 7 swaps and 8 minimum launch/settle allowances.
  const rangeM = (7200 - 7 * 180 - 8 * 20) * .6
  expect(rangeM).toBe(3468)
  expect(detail.map(row => row.detailMm)).toEqual([10, 25, 35, 50])
  for (const row of detail) {
    const diameterM = .8 * row.detailMm
    expect(row.ceilingM2).toBe(rangeM * diameterM)
    expect(row.exceedsWindow).toBe(row.detailMm !== 50)
    const distanceM = 100000 / diameterM
    expect((row.packs - 1) * 454.2).toBeLessThan(distanceM)
    expect(row.packs * 454.2).toBeGreaterThanOrEqual(distanceM)
    const seconds = distanceM / .6 + row.packs * 20 + (row.packs - 1) * 180
    expect(row.minutes).toBe(Math.ceil(seconds / 60))
    // Two packs already included. Four seasons, five visits, one crew member.
    expect(row.seasonalCents).toBe(Math.round((133239 + 6000 * (row.packs - 2)) / 4 + 15000 + 9800 + row.minutes * 40 * 5))
  }
  expect(dense).toMatchObject({ sites: 30, packs: 30, minutes: 458, photos: 450 })
  expect(transfers.map(row => row.delay)).toEqual([0, 2, 3, 4, 5])
  for (const row of transfers) {
    // Five visits at $24/hour. Price 15 or 29 transfers per visit.
    expect(row.standard).toEqual({ minutes: 487 + 15 * row.delay, cents: 200510 + 3000 * row.delay })
    expect(row.dense).toEqual({ minutes: 458 + 29 * row.delay, cents: 191710 + 5800 * row.delay })
    expect(row.dense.cents < row.standard.cents).toBe(row.delay <= 3)
  }
  expect(baseline).toEqual({
    imageLimit: 6, laneLimit: 18,
    sharedHome: { sites: 6, packs: 24, minutes: 359, photos: 480, longestSeconds: 725 },
    seven: { sites: 7, packs: 28, minutes: 414, photos: 560, longestSeconds: 713, hoverW: 259, usableSeconds: 720 },
    twelve: { sites: 12, packs: 24, minutes: 348, photos: 480, longestSeconds: 697, hoverW: 259, usableSeconds: 720 },
    split: { sites: 16, longestSeconds: 737, altitudeAglM: 60, detailMm: 125, packs: 32, photos: 480, minutes: 487, reachCeilingM: 227.1, cornerM: 235.8 },
    pricing: { extraPacks: 30, extraCents: 180000, attempts: 5, seasonalCents: 200510, serviceCents: 83200 },
    plots: [
      { squareMetres: 500, headingDeg: 0, photos: 96, packs: 2, seconds: 776 },
      { squareMetres: 1000, headingDeg: 90, photos: 190, packs: 4, seconds: 1764 },
    ],
  })
})

test('fence replay clips the aerial view to each measured gap in walking order', () => {
  expect(fenceWalk.map(s => s.tiles.map(t => [t.x, t.w, t.label]))).toEqual([
    [[36, 528, '25 mm measured'], [36, 528, '25 mm stable']],
    [[36, 528, '100 mm measured'], [36, 264, '50 mm stable'], [300, 264, '50 mm change']],
    [[36, 528, '100 mm measured'], [36, 528, '100 mm stable']],
    [[36, 528, '8000 mm measured'], [36, 528, '8000 mm unknown']],
  ])
  expect(fenceWalk[2]!.detail).toContain('5000 to 5100 mm')
  expect(fenceWalk[3]!.detail).toContain('section 4')
})

test('Colorado replay preserves the profile scale and withholds every contribution without the deepest sample', () => {
  expect(depthReplay[0]!.metric).toBe('24.9 mm deficit')
  expect(depthReplay[0]!.tiles.map(t => [t.y, t.h, t.label])).toEqual([
    [26, 44, '75 mm   ·   2.55 mm excess'],
    [70, 88, '300 mm   ·   3.6 mm excess'],
    [158, 88, '600 mm   ·   7.8 mm deficit'],
    [246, 88, '900 mm   ·   17.1 mm deficit'],
  ])
  expect(depthReplay[1]!.metric).toBe('Deficit unknown')
  expect(depthReplay[1]!.tiles.map(t => t.label)).toEqual([
    '75 mm   ·   Recorded', '300 mm   ·   Recorded', '600 mm   ·   Recorded', '900 mm   ·   Missing',
  ])
  expect(depthReplay[1]!.tiles.every(t => t.fill === '#aec0bf')).toBe(true)
  expect(JSON.stringify(depthReplay[1])).not.toContain('24.9')
})

test('net field time and fresh pack gaps are independent of paid crew time and seasonal repeats', () => {
  const { split, dense, transfers } = seed.capacity
  const check = (minutes: string, packs: string, move = 3) => siteShortfalls([split, dense], move, minutes, packs)
  expect(check('540', '30')).toEqual([
    { sites: 16, minutes: 532, packs: 32, longestSeconds: 737, extraSeconds: 0, extraMinutes: 0, extraPacks: 2 },
    { sites: 30, minutes: 545, packs: 30, longestSeconds: 742, extraSeconds: 0, extraMinutes: 5, extraPacks: 0 },
  ])
  for (const { delay, standard, dense: second } of transfers) {
    const empty = check('0', '0', delay)!
    expect(empty.map(row => row.extraMinutes)).toEqual([standard.minutes, second.minutes])
    expect(empty.map(row => row.extraPacks)).toEqual([32, 30])
    for (const row of empty) {
      const exact = check(String(row.minutes), String(row.packs), delay)!
      expect(exact.find(item => item.sites === row.sites)).toMatchObject({ extraMinutes: 0, extraPacks: 0 })
    }
  }
  for (const bad of ['', ' ', '01', '-1', '0.1', '1e2', '10000']) {
    expect(check(bad, '30')).toBeNull()
    expect(check('540', bad)).toBeNull()
  }
  expect(check('1441', '32')).toBeNull()
  expect(check('1440', '9999')).toHaveLength(2)
  expect(check('120', '2', -1)).toBeNull()
})

test('site forecasts include return labour on five attempts and retain only comparable bids', () => {
  const price = (move: number, drive: string, setup: string, process: string) =>
    priceSiteVisits(seed.sharedLedger, [seed.capacity.split, seed.capacity.dense], move, drive, setup, process, '1440', '32')
  for (const row of seed.capacity.transfers) {
    const original = price(row.delay, '0', '0', '0')!
    expect(original.prices.map(p => p.seasonalCents)).toEqual([row.standard.cents, row.dense.cents])
    const changed = price(row.delay, '40', '15', '45')!
    expect(decodeURIComponent(changed.csv.split(',')[1]!)).toBe(changed.ledger)
    const result = compareFarmCosts(changed.ledger)
    expect(result.results.map(p => p.name)).toEqual(['sites-16', 'sites-30', 'service'])
    expect(result.results[2]!.seasonalCents).toBe(83200)
    for (const [i, plan] of [row.standard, row.dense].entries()) {
      expect(result.results[i]).toMatchObject({
        seasonalCents: plan.cents + 20000, crewMinutes: 5 * (plan.minutes + 100),
        attempts: 5, travelCents: 7500, rejected: 1, purchaseCents: original.prices[i]!.purchaseCents,
      })
    }
  }
  for (const bad of ['-1', '1441', '1.5', '1e2', '03', '', ' ']) expect(price(0, '0', bad, '0')).toBeNull()
  expect(price(0, '1440', '1440', '1440')!.plans[0]!.minutes).toBe(487 + 4320)
})

test('site comparison formats both valid bids and never awards a tie to the second layout', () => {
  const { split, dense } = seed.capacity
  const price = (second: typeof dense, delay: number) =>
    priceSiteVisits(seed.sharedLedger, [split, second], delay, '40', '15', '45', '1440', '32')!
  const lower = price(dense, 3)
  expect(lower.prices.map(row => row.dollars)).toEqual(['2295.10', '2291.10'])
  expect(lower.comparison).toBe('30 sites cost less.')
  expect(price(dense, 4).comparison).toBe('16 sites cost less.')
  expect(price({ ...split, sites: dense.sites }, 0).comparison).toBe('Both layouts cost the same.')
})

test('visit replay separates a one minute delay from pack reuse and withholds infeasible prices', () => {
  expect(seed.visit.cases).toEqual([
    { chargedPackLimit: 2, delay: 0, eligible: 8, waitSeconds: 0, marginSeconds: 29, totalCents: 67759 },
    { chargedPackLimit: 2, delay: 60, eligible: 0, waitSeconds: 0, marginSeconds: -31, totalCents: null },
    { chargedPackLimit: 1, delay: 0, eligible: 0, waitSeconds: 4500, marginSeconds: -4471, totalCents: null },
    { chargedPackLimit: 1, delay: 60, eligible: 0, waitSeconds: 4500, marginSeconds: -4531, totalCents: null },
  ])
})

test('one failed plot visit adds crew and travel, with ten accepted maps and one purchase of the packs', () => {
  const [schedule, ...blocked] = seed.visit.cases
  const initial = plotComparison(schedule!, false, '2150.00')!
  const repeat = plotComparison(schedule!, true, '2150.00')!
  expect(initial).toMatchObject({ visits: 10, firstSeasonCents: 214194, comparison: 'Owning costs $8.06 less.' })
  expect(repeat).toMatchObject({ visits: 11, firstSeasonCents: 219870, comparison: 'Service costs $48.70 less.' })
  expect(initial.inventoryCents).toBe(11000)
  expect(repeat.inventoryCents).toBe(initial.inventoryCents)
  expect(repeat.firstSeasonCents - initial.firstSeasonCents).toBe(1200 + 4476)
  for (const work of [initial, repeat]) {
    expect(work.crewCents).toBe(Math.ceil(5371 * work.visits * 3000 / 3600))
    expect(work.travelCents).toBe(1200 * work.visits)
    expect(work.supervisionCents).toBe(0)
    expect(work.firstSeasonCents).toBe(143435 - 12000 + 15000 + work.inventoryCents + work.crewCents + work.travelCents)
  }
  expect(plotComparison(schedule!, true, '2198.7')?.comparison).toBe('Both options cost the same.')
  expect(plotComparison(schedule!, true, '2198.69')?.comparison).toBe('Service costs $0.01 less.')
  for (const quote of ['', '0.001', '2e3', '-20', '2150 USD'])
    expect(plotComparison(schedule!, false, quote)?.comparison).toStartWith('Enter a total')
  for (const row of blocked)
    for (const retry of [true, false]) expect(plotComparison(row, retry, '2150')).toBeNull()
})

test('site forecasts exclude unsupported layouts from prices, attempts, purchase limits and downloads', () => {
  const { split, dense } = seed.capacity
  const price = (window: string, packs: string) =>
    priceSiteVisits(seed.sharedLedger, [split, dense], 3, '40', '15', '45', window, packs)
  for (const [window, packs] of [['540', '30'], ['531', '32'], ['545', '29'], ['1441', '32'], ['545', ''], ['545', '032']] as const)
    expect(price(window, packs)).toBeNull()
  for (const [window, packs, sites, seasonal, minutes] of [['532', '32', 16, 229510, 3160], ['545', '30', 30, 229110, 3225]] as const) {
    const trip = price(window, packs)!
    expect(trip.filename).toBe('forecast-x500-3-40-15-45-' + window + 'min-' + packs + 'packs-777s.csv')
    expect(trip.comparison).toBe('Only the ' + sites + '-site layout fits the time and pack limits.')
    expect(trip.prices).toHaveLength(1)
    expect(trip.prices[0]).toMatchObject({ sites, seasonalCents: seasonal, crewMinutes: minutes, attempts: 5, rejected: 1 })
    const ledger = decodeURIComponent(trip.csv.split(',')[1]!)
    expect(ledger).not.toContain(sites === 16 ? 'sites-30' : 'sites-16')
    const report = compareFarmCosts(ledger)
    expect(report.results.map(item => item.name)).toEqual(['sites-' + sites, 'service'])
    expect(report.purchaseLimits.map(item => item.fleet)).toEqual(['sites-' + sites])
  }
  expect(price('545', '32')!.prices.map(item => item.sites)).toEqual([16, 30])
})

test('short pest walk reveals field predictions only after both simulated findings', () => {
  expect(shortWalk.map(frame => frame.metric)).toEqual([
    '0 of 2 checked', '1 of 2 checked', '2 of 2 checked', '1 miss · 94 unchecked',
  ])
  for (const frame of shortWalk) {
    expect(frame.tiles).toHaveLength(96)
    expect(frame.tiles.flatMap((tile, i) => tile.label ? [[i, tile.label]] : [])).toEqual([[63, '1'], [78, '2']])
  }
  for (const frame of shortWalk.slice(0, 3)) {
    expect(frame.tiles.some(tile => tile.fill === '#ffd178')).toBe(false)
    expect(frame.detail).not.toMatch(/miss|flagged|clear/i)
  }
  expect(shortWalk[0]!.tiles[63]!.fill).toBe(shortWalk[0]!.tiles[78]!.fill)
  expect(shortWalk[1]!.tiles[63]!.fill).not.toBe(shortWalk[0]!.tiles[63]!.fill)
  expect(shortWalk[1]!.tiles[78]!.fill).toBe(shortWalk[0]!.tiles[78]!.fill)
  expect(shortWalk[2]!.tiles[78]!.fill).not.toBe(shortWalk[1]!.tiles[78]!.fill)
  expect(shortWalk[3]!.tiles.filter(tile => tile.fill === '#ffd178')).toHaveLength(10)
  expect(shortWalk[3]!.action).toContain('False alarms remain unassessed')
})

test('shared access includes a third layout only within both limits and compares service independently', () => {
  const { split, dense, sharedHome } = seed.capacity
  const price = (minutes: string, packs: string, layouts = [split, dense, sharedHome]) =>
    priceSiteVisits(seed.sharedLedger, layouts, 3, '40', '15', '45', minutes, packs)
  expect(price('373', '24')).toBeNull()
  expect(price('374', '23')).toBeNull()
  const only = price('374', '24')!
  expect(only.filename).toBe('forecast-x500-shared-3-40-15-45-374min-24packs-777s.csv')
  expect(only.prices).toHaveLength(1)
  expect(only.prices[0]).toMatchObject({ sites: 6, minutes: 474, crewMinutes: 2370, seasonalCents: 185910 })
  expect(only.service).toBe('Service costs $1027.10 less per season than the cheapest included layout.')
  expect(price('545', '32')!.comparison).toBe('6 sites cost least.')
  expect(price('545', '32', [split, dense])!.ledger).not.toContain('sites-6')
  const tied = { ...sharedHome, sites: 7, minutes: sharedHome.minutes - 3 }
  expect(price('545', '32', [split, tied, sharedHome])!.comparison).toBe('7 and 6 sites tie for lowest layout cost.')
})

test('strip replay discloses sub-microlitre contact and rewinds without carrying future results', () => {
  expect(firstStripStep).toBe(113)
  expect(waterFrames(lastWaterStep).map(row => row.strip)).toEqual(['0.000', '0.000', '3.848'])
  expect(waterFrames(firstStripStep)[2]).toMatchObject({ time: '2.26', reached: true, strip: 'Under 0.001' })
  expect(waterFrames(firstStripStep - 1).every(row => !row.reached)).toBe(true)
})

test('each fixed route needs its longest flight after reserve even with spare packs and extra field time', () => {
  const { availableWh, reservePercent, hoverW } = surveyModel.power
  expect(Number(modeledPackSeconds)).toBe(availableWh * (100 - reservePercent) * 36 / hoverW)
  const { split, dense, sharedHome } = seed.capacity
  const layouts = [split, dense, sharedHome]
  const offer = (seconds: string) => priceSiteVisits(seed.sharedLedger, layouts, 3, '40', '15', '45', '1440', '9999', seconds)
  for (const bad of ['', '0725', '725.5', '778', '-1', '1e2']) {
    expect(siteShortfalls(layouts, 3, '1440', '9999', bad)).toBeNull()
    expect(offer(bad)).toBeNull()
  }
  expect(siteShortfalls([{ ...dense, longestSeconds: NaN }], 3, '1440', '9999')).toBeNull()
  for (let seconds = 0; seconds <= 777; seconds++) {
    const included = [737, 742, 725].flatMap((limit, index) => seconds >= limit ? [layouts[index]!.sites] : [])
    const trip = offer(String(seconds))
    expect(trip?.prices.map(row => row.sites) ?? []).toEqual(included)
    if (!trip) continue
    expect(trip.filename.endsWith('-' + seconds + 's.csv')).toBe(true)
    expect(calculateFarmCosts(trip.ledger).results.map(row => row.name)).toEqual([...included.map(n => 'sites-' + n), 'service'])
  }
})

test('seven launch points have independent access, time, inventory and per-flight constraints', () => {
  const { split, dense, sharedHome, seven } = seed.capacity
  const price = (minutes: string, packs: string, seconds: string, access = true) =>
    priceSiteVisits(seed.sharedLedger, [split, dense, sharedHome, ...(access ? [seven] : [])],
      3, '40', '15', '45', minutes, packs, seconds)
  expect(price('545', '32', '720', false)).toBeNull()
  expect(price('431', '28', '720')).toBeNull()
  expect(price('432', '27', '720')).toBeNull()
  expect(price('432', '28', '712')).toBeNull()
  const offer = price('432', '28', '713')!
  expect(offer.filename).toBe('forecast-x500-shared-seven-3-40-15-45-432min-28packs-713s.csv')
  expect(offer.prices).toHaveLength(1)
  expect(offer.prices[0]).toMatchObject({ sites: 7, packs: 28, crewMinutes: 2660, seasonalCents: 203510 })
  expect(calculateFarmCosts(offer.ledger).results.map(row => row.name)).toEqual(['sites-7', 'service'])
  expect(price('545', '32', '777')!.prices.map(row => row.sites)).toEqual([16, 30, 6, 7])
})

test('forecast marker work on all five attempts only when the seven-site plan and ground access permit it', () => {
  const price = (packs: string) => priceSiteVisits(seed.sharedLedger, [seed.capacity.seven, seed.capacity.sharedHome],
    3, '40', '15', '45', '540', packs, '777')
  const offer = price('28')!
  const estimate = (seconds: string, placement: string, outside = false) =>
    markerCosts(seed.sharedLedger, offer, seed.markerPlans, seconds, placement, outside)
  expect(markerCosts(seed.sharedLedger, price('24'), seed.markerPlans, '5', '0', true)).toBeNull()
  expect(markerCosts(seed.sharedLedger, null, seed.markerPlans, '5', '0', true)).toBeNull()
  for (const v of ['', '0', '05', '1.5', '-2', '301', 'Infinity']) expect(estimate(v, '0')).toBeNull()
  for (const v of ['', '00', '1e2', '3001', '-1']) expect(estimate('5', v)).toBeNull()
  const inside = estimate('5', '0')!
  expect(inside.prices).toHaveLength(1)
  expect(inside.prices[0]).toMatchObject({ observations: 5774, positions: 608, outside: 0, extra: 482, total: 1014, dollars: '2999.10' })
  expect(inside.ledger).not.toContain('extended')
  const both = estimate('5', '0', true)!
  expect(both.prices[1]).toMatchObject({ observations: 4592, positions: 588, outside: 136, extra: 383, total: 915, dollars: '2801.10' })
  const rows = calculateFarmCosts(decodeURIComponent(both.csv.split(',')[1]!)).results
  expect(rows.map(r => [r.name, r.crewMinutes, r.seasonalCents])).toEqual([
    ['seven-inside', 5070, 299910], ['seven-extended', 4575, 280110], ['service', 80, 83200],
  ])
  expect(estimate('5', '60')!.prices[0]).toMatchObject({ extra: 1090, total: 1622, dollars: '4215.10' })
  expect(estimate('300', '3000')!.prices[0]!.extra).toBe(59270)
  expect(estimate('1', '1')!.prices[0]!.extra).toBe(107)
  expect(offer.prices.find(p => p.sites === 7)!.seasonalCents).toBe(203510)
})

test('twelve-site savings disappear when moves take too long and neither plan borrows the other marker counts', () => {
  const { seven, twelve } = seed.capacity
  const offer = (move: number, minutes = '545', seconds = '720') =>
    priceSiteVisits(seed.sharedLedger, [seven, twelve], move, '40', '15', '45', minutes, '28', seconds)
  const prices = offer(3)!
  expect(prices.prices.map(row => row.seasonalCents)).toEqual([203510, 187310])
  expect(offer(17)!.plans.map(p => p.sites)).toEqual([7, 12])
  expect(offer(18)!.plans.map(p => p.sites)).toEqual([7])
  expect(offer(3, '381', '697')!.plans.map(p => p.sites)).toEqual([12])
  expect(offer(3, '380')).toBeNull()
  expect(offer(3, '545', '696')).toBeNull()
  for (const move of [19, 20]) {
    const [a, b] = offer(move, '700')!.prices
    expect(a!.seasonalCents - b!.seasonalCents).toBe(19200 - 1000 * move)
  }
  const marked = markerCosts(seed.sharedLedger, prices, seed.twelveMarkerPlans, '5', '0', true, 12)!
  expect(marked.prices).toMatchObject([
    { observations: 4770, positions: 608, outside: 0, extra: 398, total: 879, seasonalCents: 266910 },
    { observations: 3936, positions: 588, outside: 136, extra: 328, total: 809, seasonalCents: 252910 },
  ])
  expect(markerCosts(seed.sharedLedger, offer(18), seed.twelveMarkerPlans, '5', '0', false, 12)).toBeNull()
})
