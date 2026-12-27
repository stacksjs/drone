import { visitArchiveLimits } from '../../artifacts/visit-limits'
import { fullStill } from '../payloads/types'
import { surveyEdges } from './edge-samples'
import type { SurveyTiming } from './stations'
import { idealStation, recordedStations, stationSpacing } from './stations'
import { seriesCapacity } from '../payloads/series-budget'
import { landingDwellMs, surveyMissionBudget } from './mission-budget'
import type { SurveyPlan } from './types'
import type { SensorVector } from '../sensors/types'
import { missionDistance } from '../missions/plan'
import { createCalibratedCamera } from '../camera/calibrated'
import { surveyGrid } from './survey-grid'
import { combinedCaptureLimit, flightCaptureLimit } from './capture-limits'

/** Only these failures can change when the same survey rotates. */
export class SurveyDirectionError extends RangeError {}

export class SurveyLaneBudgetError extends SurveyDirectionError {
  constructor(readonly laneId: string, readonly requiredWh: number, readonly usableWh: number,
    readonly photos: number, readonly photoLimit: number, readonly storage: 'raw' | 'series') {
    const reasons = []
    if (requiredWh > usableWh) {
      const near = requiredWh.toFixed(2) === usableWh.toFixed(2)
      reasons.push(near ? `energy ${requiredWh} > ${usableWh} Wh` : `energy ${requiredWh.toFixed(2)} > ${usableWh.toFixed(2)} Wh`)
    }
    if (photos > photoLimit) reasons.push(`${storage} images ${photos} > ${photoLimit}`)
    super(`Whole lane exceeds single-flight budget for ${laneId}, ${reasons.join(', ')}`)
  }
}

interface Sortie {
  firstLane: string
  lastLane: string
  distanceM: number
  estimatedSeconds: number
  requiredWh: number
  marginAboveReserveWh: number
  estimatedPhotos: number
}

function distance(a: SensorVector, b: SensorVector) {
  return missionDistance(a.map((n, i) => n - b[i]!), 'scaled')
}

export function surveyStorage(plan: Pick<SurveyPlan, 'captureSpacingM' | 'config'>, series: unknown) {
  if (series === undefined) return
  const storage = seriesCapacity(series)
  const { calibration, speedMps } = plan.config
  if (calibration.output.width !== 640 || calibration.output.height !== 480
    || storage.maxCycleMs * speedMps > 1000 * stationSpacing(plan)) throw new RangeError('Series dimensions or capture cycle incompatible with survey')
  return storage
}

/** Preserve the order of additions at the energy boundary. */
export function surveyFlightSeconds(travelSeconds: number, lanes: number, minTriggerIntervalMs: number, model?: SurveyPlan['config']['deadlineModel']) {
  return travelSeconds + 16 + lanes * Math.max(4, minTriggerIntervalMs / 1000) + landingDwellMs(model) / 1000
}

/** Ordered whole lanes only. Each edge in the partition includes its own vertical launch and landing. */
export function partitionSurvey(plan: SurveyPlan, series?: unknown, timing?: SurveyTiming) {
  return partition(plan, false, series, timing)
}

// Full still acquisition persists each independent request to disk.
// It cannot be used to enlarge raw simulation or preview series budgets.
export function partitionStillVisit(plan: SurveyPlan) {
  const { calibration, simulatorSplit, simulationMath, deadlineModel } = plan.config
  if (calibration.evidence !== 'declared-bench' || calibration.modeId !== fullStill.modeId
    || calibration.output.width !== fullStill.width || calibration.output.height !== fullStill.height
    || simulatorSplit || simulationMath || deadlineModel) throw new TypeError('Expected a full still bench survey')
  return partition(plan, true)
}

function partition(plan: SurveyPlan, stills: boolean, series?: unknown, timing?: SurveyTiming) {
  const { lanes, config } = plan
  const { terrain, speedMps, power, altitudeAglM, calibration } = config
  const usableWh = power.availableWh * (1 - power.reservePercent / 100)
  const overhead: SensorVector = [0, 0, terrain.downAtOriginM - altitudeAglM]
  const storage = surveyStorage(plan, series)
  const photoLimit = stills ? visitArchiveLimits.frames : storage?.photoLimit ?? flightCaptureLimit(calibration.output)
  const spacingM = stationSpacing(plan)
  const counts = lanes.map(lane => 1 + Math.floor(lane.lengthM / spacingM))
  const estimatedPhotos = counts.reduce((a, b) => a + b, 0)
  if (stills && estimatedPhotos > visitArchiveLimits.frames)
    throw new SurveyDirectionError('Full still survey exceeds one visit of ' + visitArchiveLimits.frames + ' photos')
  if (estimatedPhotos > 2048) throw new SurveyDirectionError('Campaign exceeds 2048 planned images')
  if (config.simulatorSplit && estimatedPhotos > combinedCaptureLimit(calibration.output))
    throw new SurveyDirectionError('Campaign exceeds combined image budget')
  if (timing && (timing.spacingM !== spacingM || timing.passes.length !== lanes.length || calibration.evidence !== 'synthetic'
    || config.origin.latitudeDeg !== 1 || config.origin.longitudeDeg !== 1 || config.origin.ellipsoidHeightM !== 100))
    throw new TypeError('Recorded timing requires the synthetic crosshatch geometry')
  const recorded = timing?.passes.map((pass, i) => {
    const lane = lanes[i]!
    if (pass.lane.id !== lane.id || pass.lane.speedMps !== speedMps || pass.lane.lengthM !== lane.lengthM
      || lane.fromM.some((v, j) => v !== pass.lane.fromM[j]) || lane.toM.some((v, j) => v !== pass.lane.toM[j])
      || !Number.isFinite(pass.elapsedMs) || pass.elapsedMs <= 0)
      throw new TypeError('Recorded pass does not match planned lane')
    const stations = recordedStations(plan, lane, pass.trace)
    const minIntervalMs = stations.length > 1
      ? Math.min(...stations.slice(1).map((s, j) => s.issuedAtMs - stations[j]!.issuedAtMs))
      : Math.max(1, Math.round(pass.elapsedMs))
    if (storage && storage.maxCycleMs > minIntervalMs) throw new RangeError('Series cycle exceeds recorded trigger interval')
    const extraSeconds = Math.max(0, pass.elapsedMs / 1000 - lane.lengthM / speedMps)
    return { pair: pass.pair, elapsedMs: pass.elapsedMs, extraSeconds, minIntervalMs,
      maxOvershootM: Math.max(...stations.map(s => s.progressM - s.stationM)), stations }
  })
  const best: { requiredWh: number, flights: Sortie[] }[] = [{ requiredWh: 0, flights: [] }]
  const rejected = new Set<string>()
  for (let end = 0; end < lanes.length; end++) {
    const last = lanes[end]!
    let path = altitudeAglM + distance(last.toM, overhead), photos = 0, extraSeconds = 0
    for (let start = end; start >= 0; start--) {
      const first = lanes[start]!
      photos += counts[start]!
      extraSeconds += recorded?.[start]?.extraSeconds ?? 0
      path += first.lengthM
      if (start < end) path += distance(first.toM, lanes[start + 1]!.fromM)
      const distanceM = altitudeAglM + distance(overhead, first.fromM) + path
      const estimatedSeconds = surveyFlightSeconds(distanceM / speedMps, end - start + 1, config.minTriggerIntervalMs, config.deadlineModel) + extraSeconds
      const requiredWh = estimatedSeconds * power.hoverW / 3600
      if (requiredWh > usableWh || photos > photoLimit) {
        if (start === end) throw new SurveyLaneBudgetError(last.id, requiredWh, usableWh, photos, photoLimit, storage ? 'series' : 'raw')
        break
      }
      const prefix = best[start], current = best[end + 1]
      // A prefix may fail its return deadline while a longer flight ends closer to home.
      if (!prefix) continue
      const total = prefix.requiredWh + requiredWh
      if (current && (current.flights.length < prefix.flights.length + 1
        || (current.flights.length === prefix.flights.length + 1 && current.requiredWh <= total))) continue
      if (config.simulatorSplit) {
        const { blockers } = surveyMissionBudget({ ...plan, routeModel: 'campaign', lanes: lanes.slice(start, end + 1) })
        if (blockers.length) {
          for (const reason of blockers) rejected.add(reason)
          // Adding lanes can only increase the task count. Other blockers
          // may change with the first lane, especially the outbound leg.
          if (blockers.includes('task-count')) break
          continue
        }
      }
      const flight = { firstLane: first.id, lastLane: last.id, distanceM, estimatedSeconds, requiredWh,
        marginAboveReserveWh: usableWh - requiredWh, estimatedPhotos: photos }
      best[end + 1] = { requiredWh: total, flights: [...prefix.flights, flight] }
    }
  }
  const solution = best[lanes.length]
  if (!solution) throw new SurveyDirectionError('No complete simulator split. Rejected segments include ' + [...rejected].join(', '))
  const { flights, requiredWh } = solution
  const positions: SensorVector[] = []
  for (const [index, lane] of lanes.entries()) {
    if (recorded) {
      for (const station of recorded[index]!.stations) positions.push(station.positionM)
      continue
    }
    for (let i = 0; i < counts[index]!; i++) positions.push(idealStation(lane, spacingM, i))
  }
  return {
    version: 1, evidence: 'planned-only', physicalFlightEnabled: false, config, areaM2: plan.areaM2,
    lanes: lanes.map((lane, i) => ({ ...lane, estimatedPhotos: counts[i] })),
    flights: flights.map(flight => {
      const start = lanes.findIndex(l => l.id === flight.firstLane)
      const end = lanes.findIndex(l => l.id === flight.lastLane)
      const ownedSimulator = surveyMissionBudget({ ...plan, routeModel: 'campaign', lanes: lanes.slice(start, end + 1) }, stills || !!storage)
      return { ...flight, ownedSimulator }
    }),
    ...(timing && recorded && { replay: {
      sourceSha256: timing.sourceSha256, source: 'synthetic-arducopter-sitl', physicalTimingVerified: false,
      extraSeconds: recorded.reduce((sum, pass) => sum + pass.extraSeconds, 0),
      minIntervalMs: Math.min(...recorded.map(pass => pass.minIntervalMs)),
      maxOvershootM: Math.max(...recorded.map(pass => pass.maxOvershootM)),
      passes: recorded.map(({ stations, ...pass }, i) => ({ ...pass, lane: lanes[i]!.id, frames: stations.map(s => s.frame) })),
    } }),
    ...(storage && { series: { ...storage, totalBudgetBytes: estimatedPhotos * storage.frameBytes + flights.length * storage.indexBytes,
      cadenceVerified: false, physicalStorageVerified: false } }),
    usableWhPerFlight: usableWh, photoLimitPerFlight: photoLimit, requiredWh, estimatedPhotos,
    estimatedSeconds: flights.reduce((sum, f) => sum + f.estimatedSeconds, 0),
    spacingM, coverage: sampleCoverage(plan, positions),
    assumptions: ['Fresh declared pack per flight. Recharge and turnaround time excluded.',
      'Constant speed and hover power. Vertical launch from the terrain plane at local home and return over home.',
      timing ? 'Recorded lane durations can only add time. Other travel and settling remain modeled. Level north-aligned camera at recorded station crossings, without exposure latency.'
        : 'Level north-aligned camera. Ideal shutter spacing without latency or tracking error.',
      'Minimum flights in lane order, then minimum estimated energy. No obstacle, fence or mission execution approval.'],
  }
}

function sampleCoverage({ config }: SurveyPlan, positions: SensorVector[]) {
  const { terrain, calibration, heldOut } = config
  const camera = createCalibratedCamera(calibration, heldOut)
  const { grid, centres } = surveyGrid(config)
  // Precompute a guaranteed conservative horizontal reach per station in North/East
  // from the camera's certified optical cone (radius <= 2 * depth) and actual perimeter rays.
  const leverN = Math.abs(camera.originBodyM[0]), leverE = Math.abs(camera.originBodyM[1]), leverD = camera.originBodyM[2]
  const w = calibration.output.width, h = calibration.output.height
  let maxRatioN = 0, maxRatioE = 0
  for (let s = 0; s <= 8; s++) {
    const u = w * s / 8, v = h * s / 8
    for (const px of [[u, 0], [u, h], [0, v], [w, v]] as [number, number][]) {
      const r = camera.bodyRay(px)
      if (r[2] > 1e-6) {
        maxRatioN = Math.max(maxRatioN, Math.abs(r[0]) / r[2])
        maxRatioE = Math.max(maxRatioE, Math.abs(r[1]) / r[2])
      }
    }
  }
  const slope = Math.hypot(terrain.gradient[0], terrain.gradient[1])
  const safeRatioN = Math.min(2, maxRatioN * 1.15 + 0.05)
  const safeRatioE = Math.min(2, maxRatioE * 1.15 + 0.05)
  const maxOpticalDepth = camera.report.maxDepthM
  const g0 = terrain.gradient[0], g1 = terrain.gradient[1], d0 = terrain.downAtOriginM
  const count = positions.length
  const posN = new Float64Array(count), posE = new Float64Array(count), posD = new Float64Array(count)
  const minN = new Float64Array(count), maxN = new Float64Array(count)
  const minE = new Float64Array(count), maxE = new Float64Array(count)
  const maxRayRadius = Math.hypot(safeRatioN, safeRatioE)
  const denom = Math.max(0.1, 1 - slope * maxRayRadius)
  for (let i = 0; i < count; i++) {
    const p = positions[i]!
    const pn = p[0], pe = p[1], pd = p[2]
    posN[i] = pn; posE[i] = pe; posD[i] = pd
    const groundAtStation = d0 + g0 * pn + g1 * pe
    const depthBound = Math.min(maxOpticalDepth, Math.max(0, (groundAtStation - pd - leverD) + slope * Math.hypot(leverN, leverE)) / denom)
    const reachN = safeRatioN * depthBound + leverN + 0.25
    const reachE = safeRatioE * depthBound + leverE + 0.25
    minN[i] = pn - reachN; maxN[i] = pn + reachN
    minE[i] = pe - reachE; maxE[i] = pe + reachE
  }
  function viewsAt(n: number, e: number) {
    const down = d0 + g0 * n + g1 * e
    let views = 0
    for (let i = 0; i < count; i++) {
      if (n < minN[i]! || n > maxN[i]! || e < minE[i]! || e > maxE[i]!) continue
      if (!camera.projectBodyPointVisible(n - posN[i]!, e - posE[i]!, down - posD[i]!)) continue
      if (++views === 2) break
    }
    return views
  }
  let areaSamples = 0, coveredSamples = 0, overlappingSamples = 0
  const missingCentresM: [number, number][] = [], singleCentresM: [number, number][] = []
  for (const { point: [n, e], included } of centres) {
    if (!included) continue
    areaSamples++
    const views = viewsAt(n, e)
    if (views > 0) coveredSamples++
    else missingCentresM.push([n, e])
    if (views > 1) overlappingSamples++
    else if (views === 1) singleCentresM.push([n, e])
  }
  // Thin extensions can lie between every grid column. Sample each ring
  // independently without giving perimeter points any weight in the area.
  const { samples, maxSpacingM } = surveyEdges(config)
  const edge = { samples: samples.length, multiple: 0, maxSpacingM, missingM: [] as [number, number][], singleM: [] as [number, number][] }
  for (const { point } of samples) {
    const views = viewsAt(...point)
    if (!views) edge.missingM.push(point)
    else if (views === 1) edge.singleM.push(point)
    else edge.multiple++
  }
  return { gridSize: grid, areaSamples, coveredSamples, overlappingSamples, missingCentresM, singleCentresM, edge,
    coveredFraction: areaSamples ? coveredSamples / areaSamples : null }
}
