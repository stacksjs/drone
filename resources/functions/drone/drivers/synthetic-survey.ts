import type { MissionWaypoint } from './messages'
import type { StoredMissionItem } from './mission-items'
import type { AutopilotDriverId } from './profiles'
import { exampleAgricultureConfig } from '../agriculture/fixtures'
import { createAgriculturePlan } from '../agriculture/planner'
import { geodeticToNed, nedToGeodetic } from '../estimation/frames'
import { driverProtocolLimits, normalizeWaypoint } from './messages'

// Fixed SITL survey fixture. No input for a field location or vehicle.
export function syntheticFarmPlan() {
  const config = exampleAgricultureConfig()
  const survey = config.survey
  survey.id = config.id = 'synthetic-crosshatch'
  survey.origin = { latitudeDeg: 1, longitudeDeg: 1, ellipsoidHeightM: 100 }
  survey.boundary = [[-20, -12], [20, -12], [20, 12], [-20, 12]]
  survey.altitudeAglM = 12
  survey.maxGsdM = 0.5
  survey.crosshatch = true
  survey.speedMps = 0.6
  survey.power.availableWh = 150
  // Analytical Brown5 corner rays at 15 m with the 4 cm camera lever.
  survey.calibration.id = 'synthetic-crosshatch-brown5'
  survey.heldOut.push(
    { id: 'far-left', pixel: [23.76, 17.82], opticalDepthM: 15, bodyPointM: [-4.5, 6, 15.04] },
    { id: 'far-right', pixel: [72.24, 54.18], opticalDepthM: 15, bodyPointM: [4.5, -6, 15.04] },
  )
  config.gridResolutionM = 1
  config.parcels[0]!.boundsM = [-20, -12, 0, 12]
  config.parcels[1]!.boundsM = [0, -12, 20, 12]
  return createAgriculturePlan(config)
}

function expectedSurvey(driver: AutopilotDriverId) {
  if (driver !== 'ardupilot' && driver !== 'px4') throw new TypeError('Unknown survey driver')
  const plan = syntheticFarmPlan()
  const { config, lanes } = plan.survey
  const endpoints = lanes.flatMap(lane => [lane.fromM, lane.toM])
  const offset = driver === 'ardupilot' ? 1 : 0
  if (endpoints.length + offset > driverProtocolLimits.missionItems) throw new RangeError('Survey exceeds mission capacity')
  const items = endpoints.map(position => {
    const { latitudeDeg, longitudeDeg } = nedToGeodetic(position, config.origin)
    return normalizeWaypoint({ command: 16, frame: 6, latitudeDeg, longitudeDeg,
      altitudeM: -position[2], acceptanceRadiusM: 0, yawDeg: 0 })
  })
  // Only ArduCopter reserves a firmware home row in MSL. PX4 would fly it as a waypoint.
  if (offset) items.unshift(normalizeWaypoint({ command: 16, frame: 5, latitudeDeg: 1, longitudeDeg: 1,
    altitudeM: 10, acceptanceRadiusM: 0, yawDeg: 0 }))
  return { plan, endpoints, items, offset }
}

export function syntheticSurveyItems(driver: AutopilotDriverId) { return expectedSurvey(driver).items }

/** Independently rebuild the expected rows so a mutation of the upload cannot bless the return. */
export function verifySyntheticSurvey(driver: AutopilotDriverId, rows: readonly StoredMissionItem[]) {
  const { plan, endpoints, items, offset } = expectedSurvey(driver)
  const { config, lanes, areaM2, estimatedPhotos } = plan.survey
  if (rows.length !== items.length) throw new Error('Survey item count mismatch')
  const home = rows[0]
  if (offset && (!home || home.command !== 16 || home.frame !== 5 || !(Math.abs(home.latitudeDeg - 1) < 0.0001
    && Math.abs(home.longitudeDeg - 1) < 0.0001 && Math.abs(home.altitudeM - 10) < 2))) throw new Error('Survey home mismatch')
  let maxHorizontalErrorM = 0
  for (let i = offset; i < items.length; i++) {
    const actual = rows[i], expected = items[i]!
    if (!actual || actual.command !== 16 || (Object.keys(expected) as (keyof MissionWaypoint)[]).some(key => actual[key] !== expected[key]))
      throw new Error('Survey waypoint mismatch at row ' + i)
    const [north, east] = geodeticToNed({ latitudeDeg: actual.latitudeDeg, longitudeDeg: actual.longitudeDeg,
      ellipsoidHeightM: config.origin.ellipsoidHeightM + actual.altitudeM }, config.origin)
    const endpoint = endpoints[i - offset]!
    maxHorizontalErrorM = Math.max(maxHorizontalErrorM, Math.hypot(north - endpoint[0], east - endpoint[1]))
  }
  // At this synthetic origin half a 1e-7 degree step on both axes is under 8 mm.
  if (!(maxHorizontalErrorM <= 0.008)) throw new Error('Survey horizontal encoding error')
  return { source: 'synthetic', parcels: plan.config.parcels.length, areaM2, lanes: lanes.length, estimatedPhotos,
    verifiedEndpoints: endpoints.length, maxHorizontalErrorM, flightExecuted: false, photosCaptured: 0 }
}

export function syntheticSurveyLane() {
  const { lanes, config } = syntheticFarmPlan().survey
  const lane = lanes.find(row => row.headingDeg === 90 && Math.abs(row.fromM[0]) < 1e-6)
  if (!lane || Math.abs(lane.lengthM - 24) > 1e-6 || lane.fromM[1] < lane.toM[1])
    throw new Error('Missing synthetic centre transect')
  return { ...lane, speedMps: config.speedMps }
}

/** Twelve independent simulator starts. Each visits two adjacent lanes in the fixed planner order. */
export function syntheticSurveyPair(pair: number) {
  const { config, lanes } = syntheticFarmPlan().survey
  if (!Number.isInteger(pair) || pair < 1 || pair > 12 || lanes.length !== 24)
    throw new Error('Invalid synthetic survey pair')
  return lanes.slice(2 * pair - 2, 2 * pair).map(lane => ({ ...lane, speedMps: config.speedMps }))
}
