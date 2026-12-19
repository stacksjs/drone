// Synthetic sensitivity study only. No calibration files or executable flight plans are exported.
import assert from 'node:assert/strict'
import { createSurveyCampaign } from '../resources/functions/drone/mapping/planner'
import { SurveyLaneBudgetError } from '../resources/functions/drone/mapping/sorties'
import { headingSummary } from '../resources/functions/drone/mapping/headings'
import base from '../examples/survey-74wh.json'
import series from '../examples/survey-series.json'
import inventory from '../examples/survey-packs.json'

// Nominal sensor dimensions, pixel pitch and focal length from Raspberry Pi's hardware table.
// Treat binning and scaling as retaining the full field. Neither lens has been measured here.
const ai = { width: 4056, height: 3040, pitchUm: 1.55, focalMm: 4.74 }
const wide = { width: 4608, height: 2592, pitchUm: 1.4, focalMm: 2.75 }
const modes = [
  { sensor: ai, width: 4056, height: 3040, disk: false },
  { sensor: ai, width: 2028, height: 1520, disk: false },
  { sensor: ai, width: 640, height: 480, disk: false },
  { sensor: ai, width: 640, height: 480, disk: true },
  { sensor: wide, width: 4608, height: 2592, disk: false },
]

function scenario({ sensor, width, height, disk }: typeof modes[number], north: number, east: number, altitudeAglM: number) {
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
    const z = opticalDepthM * 5
    const u = pixel[0]! / 640, v = pixel[1]! / 480
    return { id, opticalDepthM: z, pixel: [u * width, v * height],
      bodyPointM: [(v - .5) * sensor.height * z / f, (.5 - u) * sensor.width * z / f, z + .04] }
  })
  const x = north / 2, y = east / 2
  const boundary = [[-x, -y], [x, -y], [x, y], [-x, y]]
  const packs = { ...inventory, windowSeconds: 7200, supervisedRecharge: null }
  const counts = { lanes: 0, campaignImages: 0, energy: 0, images: 0, both: 0, planned: 0, eligible: 0 }
  const results = []
  for (let headingDeg = -165; headingDeg <= 180; headingDeg += 15) {
    try {
      const plan = createSurveyCampaign({ ...base, id: name, calibration, heldOut, boundary, headingDeg, altitudeAglM,
        crosshatch: false }, disk ? series : undefined)
      const row = headingSummary(plan, packs)
      counts.planned++
      if (row.eligible) counts.eligible++
      results.push({ ...row, simulatorBlockersByFlight: plan.flights.map(flight => flight.ownedSimulator.blockers) })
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
  const nominalGsdM = (altitudeAglM - .04) * Math.max(sensor.width / width, sensor.height / height) / f
  return { name, north, east, altitudeAglM, nominalGsdM, counts, results }
}

export function compareFarmOptics() {
  assert.equal(base.calibration.evidence, 'synthetic')
  const scenarios = modes.flatMap(mode => [scenario(mode, 50, 20, 12), ...[12, 30, 60].map(h => scenario(mode, 400, 250, h))])
  return { evidence: 'synthetic', physicalFlightEnabled: false, scenarios }
}

if (import.meta.main) console.log(JSON.stringify(compareFarmOptics(), null, 2))
