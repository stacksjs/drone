// Synthetic sensitivity study only. No calibration files or executable flight plans are exported.
import assert from 'node:assert/strict'
import { seamSupport } from '../resources/functions/drone/mapping/seam'
import { idealStation } from '../resources/functions/drone/mapping/stations'
import { projectSurveyFootprint } from '../resources/functions/drone/mapping/geometry'
import { createSurveyCampaign } from '../resources/functions/drone/mapping/planner'
import { SurveyLaneBudgetError, surveyFlightSeconds } from '../resources/functions/drone/mapping/sorties'
import { combinedCaptureLimit, surveyTriggerFraction } from '../resources/functions/drone/mapping/capture-limits'
import { headingSummary } from '../resources/functions/drone/mapping/headings'
import base from '../examples/survey-74wh.json'
import series from '../examples/survey-series.json'
import inventory from '../examples/survey-packs.json'

// Nominal sensor dimensions, pixel pitch and focal length from Raspberry Pi's hardware table.
// Treat binning and scaling as retaining the full field. Neither lens has been measured here.
const ai = { width: 4056, height: 3040, pitchUm: 1.55, focalMm: 4.74 }
const wide = { width: 4608, height: 2592, pitchUm: 1.4, focalMm: 2.75 }
const diskMode = { sensor: ai, width: 640, height: 480, disk: true }
const depthScale = 5
const windowSeconds = 7200
const modes = [
  { sensor: ai, width: 4056, height: 3040, disk: false },
  { sensor: ai, width: 2028, height: 1520, disk: false },
  { sensor: ai, width: 640, height: 480, disk: false },
  diskMode,
  { sensor: wide, width: 4608, height: 2592, disk: false },
]

function cameraModel({ sensor, width, height, disk }: typeof modes[number]) {
  const f = sensor.focalMm * 1000 / sensor.pitchUm
  const name = `synthetic-${width}x${height}-${disk ? 'series' : 'raw'}`
  const calibration = {
    ...base.calibration, id: name, modeId: name,
    intrinsics: { width: sensor.width, height: sensor.height, fx: f, fy: f,
      cx: sensor.width / 2, cy: sensor.height / 2, distortion: [0, 0, 0, 0, 0] },
    output: { width, height, crop: [0, 0, sensor.width, sensor.height] },
  }
  // Ideal pinhole correspondences only exercise the planner's synthetic path.
  const heldOut = base.heldOut.map(({ id, opticalDepthM, pixel }) => {
    const z = opticalDepthM * depthScale
    const u = pixel[0]! / 640, v = pixel[1]! / 480
    return { id, opticalDepthM: z, pixel: [u * width, v * height],
      bodyPointM: [(v - .5) * sensor.height * z / f, (.5 - u) * sensor.width * z / f, z + .04] }
  })
  return { name, calibration, heldOut }
}

// Small rectangle near each requested resolution for actual campaign checks.
export function farmDetailPlot(detailMm: number, headingDeg: number) {
  const { name, calibration, heldOut } = cameraModel(diskMode)
  const { fx } = calibration.intrinsics
  const maxGsdM = detailMm / 1000
  const depth = .999 * maxGsdM * fx * diskMode.width / ai.width
  return { ...base, id: name, calibration, heldOut, headingDeg, maxGsdM, crosshatch: false,
    boundary: [[-9, -5], [9, -5], [9, 5], [-9, 5]], altitudeAglM: depth + .04 }
}

function scenario({ sensor, width, height, disk }: typeof modes[number], north: number, east: number, altitudeAglM: number, direction?: number) {
  const { name, calibration, heldOut } = cameraModel({ sensor, width, height, disk })
  const x = north / 2, y = east / 2
  const boundary = [[-x, -y], [x, -y], [x, y], [-x, y]]
  const packs = { ...inventory, windowSeconds, supervisedRecharge: null }
  const counts = { lanes: 0, campaignImages: 0, energy: 0, images: 0, both: 0, planned: 0, eligible: 0 }
  const results = []
  for (let headingDeg = -165; headingDeg <= 180; headingDeg += 15) {
    if (direction !== undefined && direction !== headingDeg) continue
    try {
      const plan = createSurveyCampaign({ ...base, id: name, calibration, heldOut, boundary, headingDeg, altitudeAglM,
        crosshatch: false }, disk ? series : undefined)
      const row = headingSummary(plan, packs)
      counts.planned++
      if (row.eligible) counts.eligible++
      results.push({ ...row, longestSeconds: Math.max(...plan.flights.map(f => Math.ceil(f.estimatedSeconds))),
        airborneSeconds: plan.flights.reduce((sum, flight) => sum + Math.ceil(flight.estimatedSeconds), 0),
        simulatorBlockersByFlight: plan.flights.map(flight => flight.ownedSimulator.blockers) })
    }
    catch (error) {
      if (error instanceof SurveyLaneBudgetError) {
        const energy = error.requiredWh > error.usableWh, images = error.photos > error.photoLimit
        assert(energy || images)
        counts[energy && images ? 'both' : energy ? 'energy' : 'images']++
      }
      else if (error instanceof RangeError && error.message === 'Invalid survey: lane resource budget') counts.lanes++
      else if (error instanceof RangeError && error.message === 'Campaign exceeds 2048 planned images') counts.campaignImages++
      else throw error
      results.push({ headingDeg, rejected: error.message })
    }
  }
  const nominalGsdM = (altitudeAglM - .04) * Math.max(sensor.width / width, sensor.height / height) / calibration.intrinsics.fx
  return { name, north, east, altitudeAglM, nominalGsdM, counts, results }
}

// A nadir image fits in a disc of radius k times depth. Sweep that disc
// continuously, even during transit, ignoring all duplicate coverage.
function limits() {
  const k = Math.sqrt(ai.width ** 2 + ai.height ** 2) * ai.pitchUm / (2000 * ai.focalMm)
  const z = base.calibration.extrinsics.translationM[2]!
  const depthM = Math.max(...base.heldOut.map(point => point.opticalDepthM)) * depthScale
  assert.deepEqual(base.calibration.extrinsics.translationM, [0, 0, .04])
  assert.deepEqual(base.terrain, { downAtOriginM: 0, gradient: [0, 0] })
  const { availableWh, reservePercent, hoverW } = base.power
  const usableSeconds = availableWh * (1 - reservePercent / 100) * 3600 / hoverW
  const distanceM = (usableSeconds - surveyFlightSeconds(0, 1, base.minTriggerIntervalMs)) * base.speedMps
  // At any height h, reach <= distance/2 - h + k*(h-z).
  assert(k < 1 && z >= 0 && distanceM > 0)
  const fieldRadiusM = Math.sqrt(200 ** 2 + 125 ** 2)
  const horizontalM = distanceM - 2 * (depthM + z)
  const radiusM = k * depthM
  // Area <= pi*r² + 2*r*horizontal. As a function of depth this
  // quadratic is concave and still increasing at the largest depth.
  assert(horizontalM > 0 && horizontalM + (Math.PI * k - 2) * depthM > 0)
  const perFlightM2 = Math.PI * radiusM ** 2 + 2 * radiusM * horizontalM
  return { usableSeconds, distanceM, fieldRadiusM, reachCeilingM: distanceM / 2,
    maxDepthM: depthM, perFlightM2, twoPacksM2: 2 * perFlightM2 }
}

// Optimistic necessary conditions for the flat 10 ha example. No route or
// flight approval follows, even if the area fits this upper bound.
export function farmDetailLimits() {
  const { distanceM } = limits()
  const overhead = surveyFlightSeconds(0, 1, base.minTriggerIntervalMs)
  const { swapSeconds } = inventory
  const { speedMps } = base
  // Each pack must pay for vertical travel too. For the nadir AI Camera,
  // r < h, so pi*r² + 2r*(distance - 2h) <= 2r*distance at every height.
  // Sum over flights, allowing different heights and free home relocation.
  const diagonalPx = Math.hypot(diskMode.width, diskMode.height)
  let windowDistanceM = 0
  assert(overhead > 0 && swapSeconds >= 0 && speedMps > 0)
  for (let flights = 1; ; flights++) {
    const seconds = windowSeconds - flights * overhead - (flights - 1) * swapSeconds
    if (seconds <= 0) break
    windowDistanceM = Math.max(windowDistanceM, Math.min(flights * distanceM, seconds * speedMps))
  }
  const areaM2 = 400 * 250
  const budget = (minimumDistanceM: number) => {
    const packs = Math.ceil(minimumDistanceM / distanceM)
    const seconds = minimumDistanceM / speedMps + packs * overhead + (packs - 1) * swapSeconds
    return { packs, minutes: Math.ceil(seconds / 60) }
  }
  assert.deepEqual(base.overlap, { front: .6, side: .6 })
  return [10, 25, 35, 50].map((detailMm) => {
    // A rectangular 640x480 frame at this maximum ground sample distance
    // has diameter at most its pixel diagonal times the allowed spacing.
    const diameterM = diagonalPx * detailMm / 1000
    const ceilingM2 = windowDistanceM * diameterM
    // The planner fits a square in the footprint disc and uses midpoint
    // lanes. Rectangle chord length is concave across each strip, so its
    // midpoint length times strip width covers at least that strip's area.
    // Round spacing up and required travel down for a conservative bound.
    const spacingM = diskMode.height * detailMm / 1000 / Math.SQRT2 * (1 - base.overlap.side)
    const spacingCm = Math.ceil(spacingM * 100)
    const minimumLaneM = Math.floor(areaM2 * 100 / spacingCm)
    const laneCeilingM2 = Math.ceil(windowDistanceM * spacingCm / 100)
    // Equal front and side overlap. Even the largest station interval
    // must allow a whole series cycle. A generous interval cannot prove capture.
    const maxStationMs = Math.ceil(Math.max(base.minTriggerIntervalMs, spacingM * surveyTriggerFraction * 1000 / speedMps))
    const lanes = { maxStationMs, cycleMs: series.maxCycleMs, spacingCm, minimumLaneM, ceilingM2: laneCeilingM2, ...budget(minimumLaneM),
      exceedsWindow: laneCeilingM2 < areaM2 }
    return { detailMm, ceilingM2: Math.ceil(ceilingM2), ...budget(areaM2 / diameterM),
      exceedsWindow: ceilingM2 < areaM2, lanes }
  })
}

function grid(rows: number, columns: number, altitudeAglM: number, direction?: number) {
  // Congruent flat blocks with independent local homes at their centres.
  // Reuse the identical local geometry. Never treat a partial block as covered.
  const block = scenario(diskMode, 400 / rows, 250 / columns, altitudeAglM, direction)
  const sites = rows * columns
  const schedules = block.results.flatMap(row => {
    if (!('eligible' in row) || !row.eligible) return []
    const packs = sites * row.flights
    const airborneSeconds = sites * row.airborneSeconds
    const swapsSeconds = (packs - 1) * inventory.swapSeconds
    return [{ headingDeg: row.headingDeg, packs, airborneSeconds, swapsSeconds, longestSeconds: row.longestSeconds,
      surveySeconds: airborneSeconds + swapsSeconds, photos: sites * row.photos,
      simulatorBlockers: row.simulatorBlockers }]
  })
  schedules.sort((a, b) => a.surveySeconds - b.surveySeconds || a.packs - b.packs)
  return { rows, columns, sites, blockNorthM: block.north, blockEastM: block.east,
    altitudeAglM, nominalGsdM: block.nominalGsdM, countsPerBlock: block.counts,
    fastest: schedules[0] ?? null, withinTwoHours: schedules.filter(s => s.surveySeconds <= windowSeconds).length }
}

export function farmSiteExample(layout: '4x4' | '6x5' = '4x4') {
  const { sites, fastest, nominalGsdM, altitudeAglM } = layout === '4x4' ? grid(4, 4, 60) : grid(6, 5, 60)
  assert(fastest && fastest.surveySeconds > windowSeconds && fastest.simulatorBlockers.length)
  const { reachCeilingM, fieldRadiusM } = limits()
  assert(reachCeilingM < fieldRadiusM)
  return { sites, altitudeAglM, detailMm: Math.ceil(nominalGsdM * 1000), packs: fastest.packs,
    longestSeconds: fastest.longestSeconds, photos: fastest.photos, minutes: Math.ceil(fastest.surveySeconds / 60),
    reachCeilingM: Math.ceil(reachCeilingM * 10) / 10, cornerM: Math.floor(fieldRadiusM * 10) / 10 }
}

// Only the synthetic flat, level, north-aligned pinhole model has rectangular
// footprints here. Inset every edge by 1 mm to exclude pixel boundaries and
// absorb the much smaller rotation roundoff checked below.
function rectangles(plan: ReturnType<typeof createSurveyCampaign>) {
  const { config } = plan
  assert(!plan.replay && config.calibration.evidence === 'synthetic')
  assert(config.calibration.intrinsics.distortion.every(d => d === 0))
  assert(config.terrain.gradient.every(g => g === 0))
  let flight = 0
  let travelM = 0, lanes = 0
  const photos = plan.lanes.flatMap((lane, index) => {
    const previous = plan.lanes[index - 1]
    if (lane.id === plan.flights[flight]!.firstLane) {
      travelM = config.altitudeAglM + Math.hypot(lane.fromM[0], lane.fromM[1])
      lanes = 0
    }
    else travelM += Math.hypot(lane.fromM[0] - previous!.toM[0], lane.fromM[1] - previous!.toM[1])
    lanes++
    const length = 1 + Math.floor(lane.lengthM / plan.spacingM)
    assert.equal(length, lane.estimatedPhotos)
    const frames = Array.from({ length }, (_, i) => {
      const corners = projectSurveyFootprint(plan, idealStation(lane, plan.spacingM, i), [1, 0, 0, 0])
      const bounds = ([0, 1] as const).map(axis => {
        const values = corners.map(p => p[axis])
        return { low: Math.min(...values), high: Math.max(...values) }
      })
      const [n, e] = [bounds[0]!, bounds[1]!]
      for (const north of [n.low, n.high]) for (const east of [e.low, e.high])
        assert(corners.some(([a, b]) => Math.abs(a - north) < 1e-8 && Math.abs(b - east) < 1e-8))
      // Split the model's 16 fixed seconds evenly across launch and
      // recovery. Include the per-lane overhead before the first trigger.
      const elapsed = surveyFlightSeconds((travelM + i * plan.spacingM) / config.speedMps, lanes, config.minTriggerIntervalMs) - 8
      assert(elapsed > 0 && elapsed < plan.flights[flight]!.estimatedSeconds)
      return { bounds, flight, offsetMs: Math.round(elapsed * 1000) }
    })
    travelM += lane.lengthM
    if (lane.id === plan.flights[flight]!.lastLane) {
      const distanceM = travelM + Math.hypot(lane.toM[0], lane.toM[1]) + config.altitudeAglM
      assert(Math.abs(distanceM - plan.flights[flight]!.distanceM) < 1e-6)
      flight++
    }
    return frames
  })
  assert(flight === plan.flights.length && photos.length === plan.estimatedPhotos)
  return photos
}

function stripSeams(sites: number, north: number, east: number, halves: {
  photos: ReturnType<typeof rectangles>, flights: number
}[]) {
  const perSite = halves[0]!.flights + halves[1]!.flights
  const losses = Array<number>(sites * perSite).fill(0)
  function side(site: number, half: number, axis: 0 | 1, start: number, length: number, cross: number) {
    const first = site * perSite + (half === 0 ? 0 : halves[0]!.flights) + 1
    return halves[half]!.photos.flatMap(({ bounds, flight }) => {
      const along = bounds[axis]!, across = bounds[1 - axis]!
      const startM = Math.max(0, along.low + .001 - start)
      const endM = Math.min(length, along.high - .001 - start)
      const marginM = Math.min(cross - across.low, across.high - cross) - .001
      return startM < endM && marginM > 0 ? [{ startM, endM, marginM, flight: first + flight }] : []
    })
  }
  const segments = []
  for (let site = 0; site < sites; site++) {
    segments.push({ strip: site + 1, join: 'centre', ...seamSupport(north,
      side(site, 0, 0, -north / 2, north, 0), side(site, 1, 0, -north / 2, north, 0)) })
    if (site + 1 === sites) continue
    for (const half of [0, 1]) {
      const start = half === 0 ? -east : 0
      segments.push({ strip: site + 1, join: half === 0 ? 'north-west' : 'north-east', ...seamSupport(east,
        side(site, half, 1, start, east, north / 2), side(site + 1, half, 1, start, east, -north / 2)) })
    }
  }
  for (const segment of segments) for (const loss of segment.losses)
    losses[loss.flight - 1] = losses[loss.flight - 1]! + loss.additionalUnsupportedM
  return { segments, minViews: Math.min(...segments.map(s => s.minViews)),
    radiusM: Math.min(...segments.map(s => s.radiusM)),
    lengthM: segments.reduce((sum, s) => sum + s.lengthM, 0),
    unsupportedM: segments.reduce((sum, s) => sum + s.unsupportedM, 0),
    flightLosses: losses.map((additionalUnsupportedM, i) => ({ flight: i + 1, additionalUnsupportedM })),
    alignmentVerified: false, stitchingVerified: false }
}

// Divide the field into equal bands. Both halves of a band share a local
// origin on the seam. Plan each half independently, including its return.
export function sharedHomeSurvey(profile: 'baseline' | 'six-loaded' | 'seven-loaded' | 'twelve-loaded' = 'baseline',
  onHalf?: (photos: ReturnType<typeof rectangles>) => void) {
  // Keep camera, coverage, reserve, speed and homes on the seam unchanged.
  // A constant 259 W leaves 720 seconds from the same 51.8 usable Wh.
  const sites = profile === 'twelve-loaded' ? 12 : profile === 'seven-loaded' ? 7 : 6
  const power = { ...base.power, hoverW: profile === 'baseline' ? base.power.hoverW : 259 }
  const usableSeconds = power.availableWh * (100 - power.reservePercent) * 36 / power.hoverW
  const blockNorthM = 400 / sites, blockEastM = 250 / 2, altitudeAglM = 60
  const { name, calibration, heldOut } = cameraModel(diskMode)
  const blocks: Parameters<typeof stripSeams>[3] = []
  const halves = ([-90, 90] as const).map(headingDeg => {
    const x = blockNorthM / 2
    const west = headingDeg < 0 ? -blockEastM : 0
    const east = west + blockEastM
    const boundary = [[-x, west], [x, west], [x, east], [-x, east]]
    const plan = createSurveyCampaign({ ...base, id: name, calibration, heldOut, boundary, headingDeg,
      altitudeAglM, power, crosshatch: false }, series)
    const row = headingSummary(plan)
    assert(row.eligible && row.edgeSamples > 0, 'Both halves require two views at every sample')
    const photos = rectangles(plan)
    blocks.push({ photos, flights: plan.flights.length })
    onHalf?.(photos)
    return { headingDeg, west, east, samples: row.samples, edgeSamples: row.edgeSamples,
      missed: row.missed, singleView: row.singleView, edgeMissed: row.edgeMissed, edgeSingleView: row.edgeSingleView,
      photos: row.photos, simulatorBlockers: row.simulatorBlockers,
      flights: plan.flights.map(f => ({ seconds: Math.ceil(f.estimatedSeconds), marginAboveReserveWh: f.marginAboveReserveWh })) }
  })
  const flights = halves.flatMap(half => half.flights)
  const packs = sites * flights.length
  const airborneSeconds = sites * flights.reduce((sum, f) => sum + f.seconds, 0)
  const swapsSeconds = (packs - 1) * inventory.swapSeconds
  const surveySeconds = airborneSeconds + swapsSeconds
  const photos = sites * halves.reduce((sum, half) => sum + half.photos, 0)
  const combinedImageLimit = combinedCaptureLimit(calibration.output)
  const blockers = new Set(halves.flatMap(half => half.simulatorBlockers))
  if (photos > combinedImageLimit) blockers.add('combined-image-budget')
  const nominalGsdM = (altitudeAglM - .04) * Math.max(ai.width / diskMode.width, ai.height / diskMode.height) / calibration.intrinsics.fx
  return { evidence: 'synthetic', physicalFlightEnabled: false, profile, power, usableSeconds, sites, blockNorthM, blockEastM, altitudeAglM,
    seams: stripSeams(sites, blockNorthM, blockEastM, blocks),
    nominalGsdM, halves, packs, photos, combinedImageLimit, longestSeconds: Math.max(...flights.map(f => f.seconds)),
    airborneSeconds, swapsSeconds, surveySeconds, minutes: Math.ceil(surveySeconds / 60),
    withinTwoHours: surveySeconds <= windowSeconds, simulatorBlockers: [...blockers] }
}

export function compareFarmSites() {
  assert.equal(base.calibration.evidence, 'synthetic')
  const layouts = [[1, 1], [2, 2], [4, 2], [4, 4]] as const
  return { evidence: 'synthetic', physicalFlightEnabled: false, sensor: 'ideal AI Camera 640x480 series',
    excluded: ['relocation', 'setup', 'travel', 'processing', 'map stitching', 'recharge'],
    limits: limits(), detail: farmDetailLimits(), sharedHome: sharedHomeSurvey(),
    loaded: [sharedHomeSurvey('six-loaded'), sharedHomeSurvey('seven-loaded'), sharedHomeSurvey('twelve-loaded')],
    grids: layouts.flatMap(([rows, columns]) => [12, 30, 60, 75].map(h => grid(rows, columns, h))) }
}

export function compareFarmOptics() {
  assert.equal(base.calibration.evidence, 'synthetic')
  const scenarios = modes.flatMap(mode => [scenario(mode, 50, 20, 12), ...[12, 30, 60].map(h => scenario(mode, 400, 250, h))])
  return { evidence: 'synthetic', physicalFlightEnabled: false, scenarios }
}

if (import.meta.main) console.log(JSON.stringify(Bun.argv.includes('--sites') ? compareFarmSites() : compareFarmOptics(), null, 2))
