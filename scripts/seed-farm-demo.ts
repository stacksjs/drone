import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerRgbCampaign } from '../resources/functions/drone/mapping/registered-rgb'
import { scoutRegisteredMaps } from '../resources/functions/drone/agriculture/pests-export'
import { blindDraw } from '../resources/functions/drone/agriculture/blind-draw'
import { groundWalk, serializeGround } from '../resources/functions/drone/agriculture/ground-client'
import { compareScouting, scoutingWorksheet } from '../resources/functions/drone/agriculture/scouting'
import { parseSurvey } from '../resources/functions/drone/agriculture/scouting-input'
import { processApplication } from '../resources/functions/drone/application/coverage'
import { simulateAerialApplication } from '../resources/functions/drone/application/runtime'
import { stripMarkerPlans } from './qualify-strip-map'
import { siteLedger } from '../resources/functions/drone/agriculture/demo-site-costs'
import { compareFarmCosts } from '../resources/functions/drone/agriculture/costs'
import { planFarmingObservation } from '../resources/functions/drone/agriculture/farming-plan'
import { compareFence } from '../resources/functions/drone/agriculture/fence'
import { measuredGaps, splitGaps, walkChecks } from '../resources/functions/drone/agriculture/fence-gaps'
import { reviewHarvest, validateHarvest } from '../resources/functions/drone/agriculture/harvest'
import { analyzeHerd } from '../resources/functions/drone/agriculture/herd'
import { analyzePests, pestHash, pestRoute } from '../resources/functions/drone/agriculture/pests'
import { compareRoots, rootPlan } from '../resources/functions/drone/agriculture/root-zone'
import { replayPx4Survey } from '../resources/functions/drone/drivers/px4-survey-replay'
import { createSurveyCampaign } from '../resources/functions/drone/mapping/planner'
import { campaignMap } from '../resources/functions/drone/mapping/campaign-map'
import { simulateSurvey } from '../resources/functions/drone/mapping/runtime'
import { Buffer } from 'node:buffer'
import { createImageData, encode } from 'ts-images'
import { importSurveyField } from '../resources/functions/drone/mapping/field'
import { compareHeadingScenarios, compareHeadings, headingSummary } from '../resources/functions/drone/mapping/headings'
import { budgetSurveyPacks } from '../resources/functions/drone/mapping/packs'
import { farmDetailLimits, farmSiteExample, sharedHomeSurvey } from './qualify-farm-optics'

// Re-run the planning limits at seed time. Never turn a price scenario into flight evidence.
function mappingCapacity(camera: string, inventory: string, shared: string) {
  const base = JSON.parse(camera)
  assert.equal(base.calibration.evidence, 'synthetic')
  assert.deepEqual([base.calibration.output.width, base.calibration.output.height, base.power.availableWh], [640, 480, 74])
  const packs = { ...JSON.parse(inventory), windowSeconds: 7200, supervisedRecharge: null }
  function campaign(north: number, east: number, headingDeg: number) {
    const x = north / 2, y = east / 2
    return createSurveyCampaign({
      ...base, crosshatch: false, headingDeg, boundary: [[-x, -y], [x, -y], [x, y], [-x, y]], holes: [],
    })
  }
  let imageLimit = 0, laneLimit = 0
  for (let angle = -165; angle <= 180; angle += 15) {
    try {
      campaign(400, 250, angle)
      assert.fail('Revisit the 10 ha forecast before presenting a newly supported heading')
    }
    catch (error) {
      if (!(error instanceof RangeError)) throw error
      if (error.message === 'Campaign exceeds 2048 planned images') imageLimit++
      else if (error.message === 'Invalid survey: lane resource budget') laneLimit++
      else throw error
    }
  }
  const plots = [25, 50].map((north, index) => {
    const headingDeg = index * 90
    const plan = campaign(north, 20, headingDeg)
    const summary = headingSummary(plan, packs)
    assert(summary.eligible)
    const budget = budgetSurveyPacks(plan, packs).selected
    assert(budget && !budget.recharges)
    return { squareMetres: plan.areaM2, headingDeg, photos: plan.estimatedPhotos, packs: budget.packs, seconds: budget.elapsedSeconds }
  })
  const split = farmSiteExample()
  const dense = farmSiteExample('6x5')
  const loaded = sharedHomeSurvey('seven-loaded')
  assert(loaded.simulatorBlockers.length && loaded.longestSeconds <= loaded.usableSeconds)
  const { seams, blockNorthM, blockEastM } = loaded
  assert.equal(seams.unsupportedM, 0)
  // Map local seam coordinates to the north-up 250 by 400 metre field.
  function path(segment: typeof seams.segments[number], start: number, end: number) {
    const bottom = 400 - (segment.strip - 1) * blockNorthM
    const x = segment.join === 'north-west' ? 0 : blockEastM
    const point = (at: number) => segment.join === 'centre'
      ? blockEastM + ' ' + (bottom - at).toFixed(3)
      : (x + at).toFixed(3) + ' ' + (bottom - blockNorthM).toFixed(3)
    return 'M' + point(start) + 'L' + point(end)
  }
  const joins = { lengthM: Math.round(seams.lengthM), minViews: seams.minViews,
    path: seams.segments.map(s => path(s, 0, s.lengthM)).join(''),
    frames: [{ flight: 0, metres: '0.00', path: '' }, ...seams.flightLosses.map(({ flight, additionalUnsupportedM }) => ({
      flight, metres: additionalUnsupportedM.toFixed(2),
      path: seams.segments.flatMap(s => s.losses.filter(loss => loss.flight === flight)
        .flatMap(loss => loss.gaps.map(g => path(s, g.startM, g.endM)))).join(''),
    }))] }
  const seven = { sites: loaded.sites, packs: loaded.packs, minutes: loaded.minutes, photos: loaded.photos,
    longestSeconds: loaded.longestSeconds, hoverW: loaded.power.hoverW, usableSeconds: loaded.usableSeconds }
  const narrow = sharedHomeSurvey('twelve-loaded')
  assert(narrow.simulatorBlockers.length && narrow.seams.unsupportedM === 0 && narrow.longestSeconds <= narrow.usableSeconds)
  const twelve = { sites: narrow.sites, packs: narrow.packs, minutes: narrow.minutes, photos: narrow.photos,
    longestSeconds: narrow.longestSeconds, hoverW: narrow.power.hoverW, usableSeconds: narrow.usableSeconds }
  const recovery = { surveySeconds: narrow.surveySeconds, swapSeconds: Number(packs.swapSeconds),
    simulatorBlockers: narrow.simulatorBlockers, halves: narrow.halves.map(half => ({
      photos: half.photos, flights: half.flights.map(({ seconds }) => ({ seconds })),
    })) }
  const paired = sharedHomeSurvey()
  assert(paired.simulatorBlockers.length && paired.photos === split.photos && paired.sites === 6)
  const sharedHome = { sites: paired.sites, packs: paired.packs, minutes: paired.minutes, photos: paired.photos, longestSeconds: paired.longestSeconds }
  // Whole minutes per move commute with rounding the full survey up once.
  const transfers = [0, 2, 3, 4, 5].map((delay) => {
    const price = (plan: typeof split) => {
      const minutes = plan.minutes + (plan.sites - 1) * delay
      return { minutes, cents: splitCosts(shared, { ...plan, minutes }).seasonalCents }
    }
    return { delay, standard: price(split), dense: price(dense) }
  })
  const detail = farmDetailLimits().map((row) => {
    const { seasonalCents, extraCents } = splitCosts(shared, row.lanes)
    return { ...row, seasonalCents: splitCosts(shared, row).seasonalCents, lanes: { ...row.lanes, seasonalCents, extraCents } }
  })
  return { imageLimit, laneLimit, plots, detail, split, pricing: splitCosts(shared, split), dense, sharedHome, seven, twelve, recovery, joins, transfers }
}

// Keep the list-price forecast intact. Reprice all five attempts as full visits
// with one inventory of packs replenished between farms, never during a visit.
function splitCosts(shared: string, split: Pick<ReturnType<typeof farmSiteExample>, 'packs' | 'minutes'>) {
  const baseline = compareFarmCosts(shared)
  const original = baseline.results.find(row => row.name === 'shared-x500')
  const service = baseline.results.find(row => row.name === 'service')
  assert(original && service && original.eachCents === 133239 && original.attempts === 5)
  assert(baseline.requested === 400000 && baseline.workItems === 4 && split.packs >= 2)
  const extraPacks = split.packs - 2
  const extraCents = extraPacks * 6000
  const revised = siteLedger(shared, [{ name: 'shared-x500', ...split }])
  const report = compareFarmCosts(revised)
  const result = report.results.find(row => row.name === 'shared-x500')
  assert(result && report.status === 'complete' && result.crewMinutes === original.attempts * split.minutes)
  assert(result.purchaseCents === original.purchaseCents + extraCents)
  return { extraPacks, extraCents, attempts: result.attempts, seasonalCents: result.seasonalCents, serviceCents: service.seasonalCents }
}

function surveyReplay() {
  const flights: Parameters<typeof replayPx4Survey>[0] = JSON.parse(readFileSync('docs/px4-sitl-crosshatch.json', 'utf8'))
  const report = replayPx4Survey(flights)
  // Keep the annotation and narration tied to the recorded location of the gap.
  assert.deepEqual(report.legs.flatMap(leg => leg.lanes.filter(lane => lane.missing.length)),
    [{ id: 'lane-5', missing: [34], supportedMetres: 39 }])
  return flights.map(({ trace, end }, index) => {
    const leg = report.legs[index]!
    const supported = leg.lanes.reduce((sum, lane) => sum + lane.supportedMetres, 0)
    const planned = supported + leg.lanes.reduce((sum, lane) => sum + lane.missing.length, 0)
    let cursor = 0
    // Last recorded sample at each playback time. Never invent a position between frames.
    const samples = Array.from({ length: 501 }, (_, i) => {
      const time = trace.at(-1)![1] * i / 500
      while (cursor + 1 < trace.length && trace[cursor + 1]![1] <= time) cursor++
      const [, , north, east, , charge, , mode] = i === 500 ? trace.at(-1)! : trace[cursor]!
      return [Number((190 + east * 10).toFixed(2)), Number((235 - north * 10).toFixed(2)),
        i === 500 ? end.batteryPercent : charge, i === 500 ? 'LANDED' : mode.toUpperCase()]
    })
    return { supported, planned, minimum: leg.minimumBatteryPercent, lanes: leg.lanes.length, samples }
  })
}

function shutdownRecording(name: string, run: ReturnType<typeof simulateAerialApplication>) {
  const arrivals: { atMs: number, amount: number }[] = []
  const report = processApplication(run, (atMs, amount) => arrivals.push({ atMs, amount }))
  const { requestedAtMs: stopMs, finalAtMs: endMs, closureVerified: verified, emittedAfterRequest } = run.shutdown
  assert(!run.physicalFlightEnabled && run.vehicle.mission.reason === 'landed' && report.unit === 'L')
  assert.equal(report.cells.length, 8 * 14)
  assert.equal(run.config.gridResolutionM, .5)
  assert(Math.abs(report.cells.reduce((sum, c) => sum + c.excludedAmount, 0) - report.excludedAmount) < 1e-12)
  const probes = run.probes.filter(probe => probe.atMs >= stopMs)
  const start = probes[0]!.state.emittedAmount
  const ml = (litres: number) => Number((litres * 1000).toFixed(3))
  const tail = probes.map(({ atMs, state }, i) => {
    assert.equal(atMs, stopMs + i * 20)
    return [ml(state.emittedAmount - start), ml(state.flowPerSecond)]
  })
  assert.equal(probes.at(-1)!.atMs, endMs)
  assert.equal(tail.at(-1)![0], ml(emittedAfterRequest))
  return {
    name, stopMs, endMs, verified, tail,
    // Keep positive values below display precision distinct from zero. Trigonometry
    // differs in the last digits between platforms, so save six significant digits.
    arrivals: arrivals.map(({ atMs, amount }) => ({ step: Math.max(0, Math.ceil((atMs - stopMs) / 20)), ml: Number((amount * 1000).toPrecision(6)) })),
    // North first. Preserve both kinds of deposition in mixed cells.
    grid: report.cells.map((cell, index) => {
      assert.equal(cell.id, `cell-${Math.floor(index / 8)}-${index % 8}`)
      return (cell.depositedAmount > 0 ? 1 : 0) + (cell.excludedAmount > 0 ? 2 : 0)
    }),
    emittedMl: ml(report.emittedAmount), excludedMl: ml(report.excludedAmount), outsideMl: ml(report.outsideAmount),
    covered: Number(report.coveredAreaM2.toFixed(2)), missed: Number(report.missedAreaM2.toFixed(2)),
  }
}

// A separate synthetic history. Keep the original two-patch comparison intact.
function spreadingVisits(route: string) {
  const { routeSha256, width, height, samplesPerSide: n, source } = pestRoute(route)
  assert.deepEqual([source, width, height, n], ['synthetic', 12, 8, 3])
  const sizes = [0, 5, 10, 18, 29, 30]
  const visits = sizes.map((size, sequence) => {
    const pixels = Buffer.alloc(width * height * n * n * 4)
    for (let y = 0; y < height * n; y++) {
      for (let x = 0; x < width * n; x++) {
        const cell = Math.floor(y / n) * width + Math.floor(x / n)
        pixels.set(cell < size ? [120, 70, 20, 1] : [20, 120, 60, 1], 4 * (y * width * n + x))
      }
    }
    const meta = {
      sequence, visitId: 'v-' + sequence, captureId: 'c-' + sequence,
      capturedAtMs: 1796518500000 - (sizes.length - 1 - sequence) * 86400000,
      calibrationId: 'cal', registrationId: 'reg-' + sequence, errorMm: 10,
    }
    const sha256 = pestHash(JSON.stringify([routeSha256, ...Object.values(meta), pestHash(pixels)]))
    return { ...meta, sha256, data: pixels.toString('base64') }
  })
  return visits.slice(-2).map(({ sequence, capturedAtMs }) => {
    const history = JSON.stringify({ routeSha256, visits: visits.slice(0, sequence + 1) })
    const { report } = analyzePests(route, history, capturedAtMs)
    const layer = report.timeline.at(-1)!
    const lost = layer.losses.filter(loss => loss === n * n).length
    assert.equal(lost, sizes[sequence])
    assert.equal(report.historicalCrossings, 1)
    assert.equal(report.unknownCells, layer.belowRelativeThreshold?.length ?? 0)
    assert(!report.treatmentAuthorized && !report.pestVerified)
    return { grid: layer.grid, lost, alerts: report.currentAlerts, unknown: report.unknownCells }
  })
}

function read(path: string) {
  return readFileSync('examples/' + path, 'utf8')
}

export function edgeRehearsal() {
  const north = JSON.parse(read('survey-strip.json'))
  const east = JSON.parse(read('survey-strip-east.json'))
  assert.deepEqual(east, { ...north, headingDeg: 90 })
  assert.equal(north.headingDeg, 0)
  // The named rows in the partner chart follow this exact perimeter in order.
  assert.deepEqual(north.boundary, [[-3, -3], [3, -3], [3, .01], [6.5, .01], [6.5, .04], [3, .04], [3, 3], [-3, 3]])
  return [north, east].map(input => {
    const { config, flights } = createSurveyCampaign(input)
    const map = campaignMap(config)
    let captures = 0
    for (let sortie = 1; sortie <= flights.length; sortie++) {
      const run = simulateSurvey({ config, sortie, seconds: 120 })
      assert(run.status === 'completed' && run.boardNeutral)
      map.add(run)
      captures += run.captures.length
    }
    const { multiple, single, missing, edge } = map.summary()
    assert.equal(single + missing, 0)
    const points = map.edgeProjectionCounts()
    assert.equal(points.length, 256)
    const rows = Array.from({ length: 8 }, (_, index) => points.slice(index * 32, index * 32 + 32)
      .map(({ ring, segment, step, count }, i) => {
        assert(ring === 0 && segment === index && step === i)
        return Math.min(2, count)
      }).join(''))
    return { heading: config.headingDeg, flights: flights.length, captures, multiple, edge, rows }
  })
}

export async function mapRehearsal() {
  const config = importSurveyField(JSON.parse(read('field-simulation.json')), read('field-simulation.geojson'))
  const { best, simulatorCandidate } = await compareHeadings(createSurveyCampaign(config))
  assert(best && best.simulatorBlockers.includes('mission-duration'))
  assert(simulatorCandidate && simulatorCandidate.flights === 2)
  const campaign = createSurveyCampaign({ ...config, headingDeg: simulatorCandidate.headingDeg })
  const map = campaignMap(campaign.config)
  const frames = []
  let captures = 0
  for (const [index, flight] of campaign.flights.entries()) {
    const run = simulateSurvey({ config: campaign.config, sortie: index + 1, seconds: 120 })
    assert(run.status === 'completed' && run.boardNeutral)
    map.add(run)
    captures += run.captures.length
    const { multiple, single, missing, excluded, rows, columns, stepN, stepE } = map.summary()
    assert.equal(excluded, 0)
    const overlap = createImageData(columns, rows, { hasAlpha: true, bitDepth: 8 })
    for (const [i, count] of map.projectionCounts().entries()) {
      assert(count !== null)
      const color = count === 0 ? [253, 138, 115] : count === 1 ? [255, 209, 120] : [85, 186, 151]
      overlap.data.set([...color, 255], 4 * i)
    }
    frames.push({
      captures, added: run.captures.length, planned: flight.estimatedPhotos,
      multiple, single, missing, total: rows * columns, aspect: columns * stepE / (rows * stepN),
      image: 'data:image/png;base64,' + Buffer.from(await map.preview()).toString('base64'),
      overlap: 'data:image/png;base64,' + Buffer.from(await encode(overlap, 'png')).toString('base64'),
    })
  }
  return { blocked: best.headingDeg, direction: simulatorCandidate.headingDeg, planned: campaign.estimatedPhotos, frames }
}

// Recreate synthetic walk 42 from the registered photos. The patch animation
// has its own visit IDs and cannot supply this worksheet's survey digest.
async function pestWalk() {
  const root = mkdtempSync(join(tmpdir(), 'demo-walk-'))
  try {
    const maps = join(root, 'maps'), review = join(root, 'review')
    const registration = await registerRgbCampaign('examples/pests/route.json', 'examples/registration/campaign.json', maps)
    await scoutRegisteredMaps(maps, registration.manifestSha256, 1796518500000, review)
    const read = (file: string) => readFileSync(join(review, file), 'utf8')
    const survey = read('survey.csv')
    const { csv, receipt } = scoutingWorksheet(survey, '42,2')
    assert.equal(csv, read('blind/checks.csv'))
    const walk = groundWalk(csv, read('blind/locations.geojson'))
    const order = blindDraw(walk.sites, '42', '2')!
    const stops = order.map(i => walk.sites[i]!.sample)
    assert.deepEqual(stops, ['cell-63', 'cell-78'])
    walk.sites[order[0]!]!.finding = 'present'
    walk.sites[order[1]!]!.finding = 'absent'
    const report = compareScouting(survey, serializeGround(walk), JSON.stringify(receipt))
    assert.equal(report.checksSha256, '2c78cc23e22eb7eb33d17085d837e14e04ff4913bd5515d2fac878e4b140ff0c')
    assert(report.source === 'synthetic' && report.draw && !report.draw.extra)
    const { totals } = report.draw
    assert(totals.misses === 1 && totals.clear.absent === 1 && totals.errorBounds.falseAlarms === null)
    const { observations } = parseSurvey(survey, report.surveySha256)
    const grid = Array.from({ length: report.samples }, (_, i) => {
      const prediction = observations.get('cell-' + i)
      assert(prediction === 'flagged' || prediction === 'clear')
      return Number(prediction === 'flagged')
    })
    return { grid, stops: stops.map(id => Number(id.slice(5))), unchecked: report.unchecked,
      misses: totals.misses, flagged: report.flagged.unchecked }
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}

// Project the committed training fixtures only. Never include a live record or observer return.
export async function seedFarmDemo() {
  const { flights, ...workflows } = await seedFarmWorkflows()
  return { flights, rehearsal: await mapRehearsal(), perimeter: edgeRehearsal(), ...workflows }
}

export async function seedFarmWorkflows() {
  const plan = await planFarmingObservation(read('farming-plan.json'))
  const { lanes, estimatedPhotos, areaM2 } = plan.plan.survey
  const roots = rootPlan(read('roots/plan.json'))
  const colorado = rootPlan(read('roots/colorado/plan.json'))
  const checks = new Map([75, 300, 600, 900].map(depth => [depth, read('roots/colorado/checks/' + depth + '.json')]))
  const complete = compareRoots(colorado, checks, 1343131200000).sites[0]!
  checks.delete(900)
  const partial = compareRoots(colorado, checks, 1343131200000).sites[0]!
  assert(complete.interval && complete.interval.lowMm === complete.interval.highMm && complete.contributions)
  assert(partial.decision === 'unavailable' && partial.interval === null && partial.contributions === null)
  assert.deepEqual(partial.missingDepthsMm, [900])
  const profile = {
    deficit: complete.interval.lowMm,
    missingDepthsMm: partial.missingDepthsMm,
    layers: complete.contributions.map(({ depthMm, thicknessMm, depletion, excess }) => {
      assert(depletion.lowMm === depletion.highMm && excess.lowMm === excess.highMm)
      return { depthMm, thicknessMm, deficit: depletion.lowMm, excess: excess.lowMm }
    }),
  }
  const moisture = compareRoots(roots, new Map([200, 450].map(depth => [depth, read('roots/checks/' + depth + '.json')])), 1796641500000)
  const harvest = await reviewHarvest(read('harvest/plan.csv'), read('harvest/samples.csv'), '2026-09-02T11:00:00Z', read('harvest/review.csv'))
  const harvestChecks = await validateHarvest(read('harvest/plan.csv'), harvest, read('harvest/independent.csv'))
  assert.equal(harvestChecks.coverage.count, 2)
  assert.equal(harvestChecks.falseReady.count, 1)
  assert.equal(harvestChecks.missedReady.count, 1)
  assert.deepEqual([harvest.standard.minBp, harvest.standard.maxBp], [6500, 6900])
  assert.deepEqual(harvestChecks.zones.flatMap(zone => zone.samples.map(sample => sample.errorBp)), [50, 50, 50, 50, 50, 50])
  const route = read('pests/route.json')
  const history = JSON.parse(read('pests/history.json'))
  const pests = analyzePests(route, JSON.stringify(history), 1796518500000)
  const { timeline, plan: pestPlan, alerts } = pests.report
  assert.equal(timeline.length, 2)
  const [first, second] = timeline
  assert(first && second && second.capturedAtMs - first.capturedAtMs === 3 * 86400000)
  const prior = analyzePests(route, JSON.stringify({ ...history, visits: history.visits.slice(0, 2) }), first.capturedAtMs)
  const tracks = first.patches.map(p => p.trackId)
  assert.equal(tracks.length, 2)
  assert.equal(pestPlan.cellMm, 1000)
  assert.equal(pestPlan.crop, 'soybean')
  assert.deepEqual(alerts.map(a => a.trackId), [tracks[0]])
  assert.equal(prior.summary.currentAlerts, 0)
  const visits = [prior, pests].map(({ report, summary }) => {
    const layer = report.timeline.at(-1)!
    assert.equal(summary.status, 'screened')
    assert.deepEqual(layer.patches.map(p => p.trackId), tracks)
    return {
      alerts: summary.currentAlerts, grid: Array.from(layer.grid),
      patches: layer.patches.map(p => ({ area: p.areaM2, cell: p.inspection.cell })),
    }
  })
  const herd = analyzeHerd(read('herd/block.json'), read('herd/occluded.json'), 1796631300000)
  const fence = compareFence(read('fence/route.json'), read('fence/prior.json'), read('fence/today.json'), 1796631300000)
  const { ranges, truth, surveySha256 } = walkChecks(read('fence/ground-checks.csv'))
  assert.equal(surveySha256, fence.summary.surveySha256)
  assert(ranges && truth.size === fence.report.segments.length)
  const gaps = fence.report.segments.flatMap(({ segment, lengthMm, spans }, index) => {
    const raw = ranges.get(segment) ?? '', finding = truth.get(segment)
    assert(finding)
    return splitGaps(measuredGaps(raw, lengthMm, finding), spans).measurements.map(gap => ({ section: index + 1, ...gap }))
  })
  const config = JSON.parse(read('application-aerial-water.json'))
  const grant = { testMode: false, authorizeImplement: true }
  const metered = simulateAerialApplication(config, grant)
  const fault = simulateAerialApplication(config, { ...grant, scenario: 'master-stuck' })
  assert(metered.status === 'completed' && fault.status === 'blocked')
  const dry = simulateAerialApplication(config, { testMode: true, authorizeImplement: false })
  const water = processApplication(dry)
  const field = importSurveyField(JSON.parse(read('field-camera.json')), read('field-plot.geojson'))
  const disk = JSON.parse(read('survey-series.json'))
  const visit = JSON.parse(read('visit/survey-packs.json'))
  const { best } = await compareHeadings(createSurveyCampaign(field, disk), visit)
  assert(best?.visit && best.totalCents && best.windowSeconds && best.visits && best.packs)
  const limited = JSON.parse(read('limited-visit/survey-packs.json'))
  const visitRoute = createSurveyCampaign({ ...field, headingDeg: best.headingDeg }, disk)
  const equipment = compareFarmCosts(read('farming-x500-costs.csv')).results.find(row => row.name === 'split-aluminum')
  assert(equipment && equipment.aircraft === 1 && equipment.sharedCents === 0)
  // The repeat build already includes two $60 packs. Replace that allowance
  // with the inventory selected by the visit planner, charged only once.
  const withoutPacksCents = equipment.eachCents - 2 * 6000
  const attempts = [best.visits, best.visits + 1].map(visits => {
    const inputs = { ...limited, chargedPackLimit: best.packs, visits }
    const { selected } = budgetSurveyPacks(visitRoute, inputs)
    assert(selected?.visit && selected.packs === best.packs && selected.meetsWindow && selected.withinInventory)
    assert.equal(selected.visit.totalSeconds, best.visit!.totalSeconds)
    if (visits === best.visits) assert.equal(selected.totalCents, best.totalCents)
    return {
      visits, inventoryCents: selected.inventoryCents, crewCents: selected.crewCents,
      travelCents: selected.visit.travelCents, supervisionCents: selected.visit.supervisionCents,
      totalCents: selected.totalCents,
    }
  })
  const cases = []
  const scenarios = [best.packs, limited.chargedPackLimit].flatMap(chargedPackLimit =>
    [0, 60].map(delay => ({
      chargedPackLimit, delay,
      inputs: { ...limited, chargedPackLimit, visit: { ...limited.visit, returnSeconds: limited.visit.returnSeconds + delay } },
    })))
  const rankings = await compareHeadingScenarios(createSurveyCampaign(field, disk), scenarios.map(row => row.inputs))
  for (const [index, { chargedPackLimit, delay, inputs }] of scenarios.entries()) {
    const comparison = rankings[index]!
    assert.equal(comparison.options.length, 24)
    assert.equal(comparison.simulatorCandidate, null)
    const budget = budgetSurveyPacks(visitRoute, inputs)
    const schedule = budget.alternatives.find(row => row.packs === chargedPackLimit)
    assert(schedule?.visit && schedule.withinInventory)
    if (chargedPackLimit === best.packs && delay === 0) {
      assert.equal(comparison.best?.headingDeg, best.headingDeg)
      assert.equal(budget.selected?.totalCents, best.totalCents)
    }
    else {
      assert.equal(comparison.best, null)
      assert.equal(budget.selected, null)
    }
    cases.push({
      chargedPackLimit, delay, eligible: comparison.options.filter(row => row.eligible).length,
      waitSeconds: schedule.waitSeconds, marginSeconds: budget.inputs.windowSeconds - schedule.visit.totalSeconds,
      totalCents: budget.selected?.totalCents ?? null,
    })
  }
  const ledger = read('farming-costs.csv')
  const sharedLedger = read('farming-shared-costs.csv')
  const comparison = compareFarmCosts(ledger)
  assert(comparison.status === 'complete' && comparison.currency === 'USD' && comparison.task === 'mapping' && comparison.evidence === 'synthetic')
  for (const source of [roots.evidence, colorado.evidence, harvest.source, pests.summary.source, herd.report.source, fence.report.source])
    assert.equal(source, 'synthetic')
  assert(!plan.physicalFlightEnabled && !harvest.harvestAuthorized && !moisture.prescriptionCreated && !pests.summary.treatmentAuthorized)
  assert(!dry.physicalFlightEnabled && dry.status === 'dry-completed' && water.emittedAmount === 0)
  return {
    flights: surveyReplay(),
    survey: { lanes: lanes.length, estimatedPhotos, areaM2: Number(areaM2.toFixed(2)) },
    roots: { profile, trigger: moisture.triggerMm, sites: moisture.sites.map(s => ({ decision: s.decision, range: s.interval })) },
    harvest: harvest.zones.map((s, i) => ({
      name: s.zone, decision: s.decision, reasons: s.reasons, check: harvestChecks.zones[i]!.check,
      readings: harvestChecks.zones[i]!.samples.map(sample => sample.valueBp / 100),
    })),
    pests: { threshold: pestPlan.alertCells, width: pestPlan.width, visits, spreading: spreadingVisits(route), walk: await pestWalk() },
    herd: { candidates: herd.summary.candidateCount, unresolved: herd.summary.unresolvedGroups,
      unseen: herd.summary.unseenCells, width: herd.report.width, grid: herd.report.grid },
    fence: { gaps, length: fence.summary.lengthMm / 1000, loss: fence.summary.flaggedMm / 1000, unknown: fence.summary.unknownMm / 1000,
      sections: fence.report.segments.map(s => s.spans.map(p => ({ state: p.state, start: p.fromMm / 1000, end: p.toMm / 1000 }))) },
    water: { emitted: water.emittedAmount, unit: water.unit,
      runs: [shutdownRecording('Dry run', dry), shutdownRecording('Metered water', metered), shutdownRecording('Failed shutoff', fault)],
      grid: water.cells.map(c => c.excludedAreaM2 ? 2 : c.prescribedAmount ? 1 : 0) },
    ledger,
    visit: {
      headingDeg: best.headingDeg, visits: best.visits, packs: best.packs, photos: best.photos,
      ownership: { withoutPacksCents, fixedCents: equipment.fixedCents, attempts,
        flights: best.flights, onSiteSeconds: best.visit.onSiteSeconds, totalSeconds: best.visit.totalSeconds },
      cases,
    },
    markerPlans: stripMarkerPlans('seven-loaded'),
    twelveMarkerPlans: stripMarkerPlans('twelve-loaded'),
    capacity: mappingCapacity(read('survey-74wh.json'), read('survey-packs.json'), sharedLedger),
    sharedLedger,
  }
}

if (import.meta.main) {
  const check = process.argv.length === 3 && process.argv[2] === '--check'
  assert(check || process.argv.length === 2, 'Use --check to compare or no arguments to regenerate')
  const seed = await seedFarmDemo()
  const json = JSON.stringify(seed, null, 2)
    .replace(/\[\s*[0-9.]+,\s*[0-9.]+,\s*[0-9]+,\s*"[A-Z]+"\s*\]/g, row => row.replace(/\s+/g, ''))
    .replace(/"tail": \[[\d.,\s\[\]]+\]/g, rows => rows.replace(/\s+/g, ''))
    .replace(/"grid": \[[-\d,\s]+\]/g, grid => grid.replace(/\s+/g, ''))
  const target = 'resources/functions/drone/agriculture/demo-seed.json'
  if (check) {
    assert(readFileSync(target, 'utf8') === json + '\n', 'The generated farm demo differs from the saved file')
    console.log('Farm demo matches the saved seed byte for byte.')
  }
  else await Bun.write(target, json + '\n')
}
