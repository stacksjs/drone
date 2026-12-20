import type { SensorVector } from '../sensors/types'
import type { NavigationDecision } from './navigator'
import type { TerrainGrid } from './terrain'
import { createNavigationFlight } from './flight-loop'
import { createNavigator } from './navigator'
import { terrainGridHighestDown } from './terrain'

/**
 * Terrain-following route campaigns on the owned physics, estimator, controller, range perception and
 * navigator with a gridded terrain model. Each scenario declares a height map and a waypoint route;
 * the navigator plans each leg inside its observed range and fence and profiles it over the grid.
 *
 * The plant's own ground stays the flat origin plane, so the vehicle cannot touch the modeled terrain.
 * Clearance is evaluated from truth position against the grid under the vehicle's body radius, and a
 * negative value would mean the vehicle flew through terrain.
 */
export const terrainCampaignScenarios = ['ridge', 'rolling', 'unmapped', 'ceiling'] as const
export type TerrainCampaignScenario = typeof terrainCampaignScenarios[number]

export const terrainCampaignModel = Object.freeze({
  clearanceM: 1.5,
  footprintM: 0.5,
  maximumGrade: 0.6,
  bodyRadiusM: 0.3,
  fenceRadiusM: 15,
  minDownM: -6,
  takeoffMs: 6000,
  arrivalM: 0.25,
})

/** A 0.5 m grid from (-4, -6) covering 20 m north and 16 m east, or less for the unmapped case. */
function grid(height: (north: number, east: number) => number, northM = 20): TerrainGrid {
  const cellM = 0.5, rows = Math.round(northM / cellM) + 1, columns = 33, downM: number[] = []
  for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) downM.push(-height(-4 + r * cellM, -6 + c * cellM))
  return { kind: 'grid', originM: [-4, -6], cellM, rows, columns, downM }
}

/** A 2.5 m flat-topped ridge across north 4.25 to 5.75 m with 1 m slopes either side. */
const ridgeHeight = (north: number) => 2.5 * Math.max(0, Math.min(1, 1.75 - Math.abs(north - 5)))

export const terrainCampaignTerrain: Readonly<Record<TerrainCampaignScenario, { grid: TerrainGrid, waypoints: [number, number][], description: string }>> = Object.freeze({
  ridge: { grid: grid(ridgeHeight), waypoints: [[5, 0], [10, 0], [5, 0], [0, 0]], description: 'over a 2.5 m ridge and back' },
  rolling: { grid: grid((n, e) => 0.8 + 0.8 * Math.sin(2 * Math.PI * n / 6) * Math.cos(2 * Math.PI * e / 7)), waypoints: [[4, 3], [8, 0], [4, -3], [0, 0]], description: 'a 5 m leg loop over 1.6 m rolling hills' },
  // The grid ends at north 8 m, so the second leg would leave the mapped terrain.
  unmapped: { grid: grid(ridgeHeight, 12), waypoints: [[5, 0], [10, 0]], description: 'a route leaving the mapped grid' },
  // A 5 m hill needs 6.5 m above the origin with clearance, beyond the 6 m fence ceiling.
  ceiling: { grid: grid(n => 5 * Math.max(0, 1 - Math.abs(n - 9) / 2)), waypoints: [[5, 0], [10, 0]], description: 'a hill taller than the fence ceiling allows' },
})

export function runTerrainCampaign(options: { scenario?: TerrainCampaignScenario, seconds?: number } = {}) {
  const scenario = options.scenario ?? 'ridge', seconds = options.seconds ?? 120
  if (!terrainCampaignScenarios.includes(scenario) || !Number.isInteger(seconds) || seconds < 20 || seconds > 600) throw new RangeError('Invalid terrain campaign: known scenario, 20..600 s')
  const k = terrainCampaignModel, { grid: terrain, waypoints } = terrainCampaignTerrain[scenario]
  const flight = createNavigationFlight()
  const navigator = createNavigator({ fenceRadiusM: k.fenceRadiusM, minDownM: k.minDownM, terrain: { grid: terrain, footprintM: k.footprintM, maximumGrade: k.maximumGrade } })
  const groundAt = (p: SensorVector) => terrainGridHighestDown(terrain, [p[0], p[1]], k.bodyRadiusM)
  let holdM: SensorVector = [0, 0, (groundAt([0, 0, 0]) ?? 0) - k.clearanceM], decision: NavigationDecision | null = null
  let leg = 0, legStartMs: number = k.takeoffMs, minClearanceM = Infinity, maxClearanceM = -Infinity, clearanceSum = 0, clearanceSamples = 0, lastReason = ''
  const legs: { waypoint: [number, number], arrivedAtMs: number, durationS: number }[] = []
  const transitions: { atMs: number, reason: string }[] = []
  for (let nowMs = 0; nowMs <= seconds * 1000; nowMs += 4) {
    flight.advance(nowMs, { obstacles: [], groundNorthSlope: 0, landingM: [40, 40, 0] })
    if (nowMs % 20 !== 0) continue
    if (nowMs >= k.takeoffMs) {
      // Clearance over the grid under the body, sampled at the host rate from takeoff on.
      const ground = groundAt(flight.truth.positionM)
      if (ground !== null) {
        const clearance = ground - flight.truth.positionM[2]
        minClearanceM = Math.min(minClearanceM, clearance); maxClearanceM = Math.max(maxClearanceM, clearance); clearanceSum += clearance; clearanceSamples++
      }
      if (leg < waypoints.length) {
        const o = flight.observe(), waypoint = waypoints[leg]!
        decision = navigator.step(o, flight.map, { mode: 'route', goalM: [waypoint[0], waypoint[1], 0], clearanceM: k.clearanceM })
        const reason = decision.state === 'navigating' ? 'navigating' : decision.reason
        if (reason !== lastReason) { transitions.push({ atMs: nowMs, reason }); lastReason = reason }
        if (decision.state === 'navigating' && decision.targetM) holdM = [...decision.targetM] as SensorVector
        if (decision.state === 'navigating' && Math.hypot(o.positionM[0] - waypoint[0], o.positionM[1] - waypoint[1]) < k.arrivalM) {
          legs.push({ waypoint, arrivedAtMs: nowMs, durationS: (nowMs - legStartMs) / 1000 })
          leg++; legStartMs = nowMs
        }
      }
    }
    flight.control(nowMs, holdM)
  }
  return {
    evidence: 'owned-terrain-campaign-simulation' as const, physicalFlightEnabled: false as const, scenario, seconds,
    description: terrainCampaignTerrain[scenario].description, model: terrainCampaignModel,
    completed: leg === waypoints.length, legs,
    final: { state: decision?.state ?? null, reason: decision?.reason ?? null },
    metrics: { minClearanceM, maxClearanceM, meanClearanceM: clearanceSamples ? clearanceSum / clearanceSamples : null },
    transitions,
    finalTruthPositionM: [...flight.truth.positionM],
  }
}
