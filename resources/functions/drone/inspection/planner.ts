import type { InspectionConfig, InspectionPlan } from './types'
import type { SensorVector } from '../sensors/types'
import type { MissionPlan, MissionTask } from '../missions/plan'
import { createCalibratedCamera } from '../camera/calibrated'
import { geodeticToEcef } from '../estimation/frames'
import { validateMission } from '../missions/plan'
import { expectPlainRecord } from '../shared/plain-data'
import { inspectionAssetPoint, inspectionSegmentSeparation } from './geometry'

function fail(reason: string): never { throw new RangeError(`Invalid inspection: ${reason}`) }
function record(v: unknown, keys: string[], name: string): Record<string, unknown> {
  return expectPlainRecord(v, keys, () => fail(`${name} fields`))
}
function bounded(v: unknown, min: number, max: number, name: string): asserts v is number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) fail(name)
}
function id(v: unknown): void { if (typeof v !== 'string' || !/^[a-z][a-z0-9-]{0,23}$/.test(v)) fail('identifier') }

/** Compile one explicitly registered bridge face into the owned bounded mission graph. */
export function createInspectionPlan(input: unknown): InspectionPlan {
  const c = record(input, ['version', 'id', 'asset', 'stations', 'standOffM', 'speedMps', 'clearance', 'quality', 'exposureTimeUs', 'power', 'calibration', 'heldOut'], 'config') as unknown as InspectionConfig
  if (c.version !== 1) fail('version'); id(c.id)
  const a = record(c.asset, ['version', 'id', 'revision', 'kind', 'frame', 'axes', 'origin', 'centerM', 'widthM', 'heightM', 'registrationSigmaM'], 'asset') as unknown as InspectionConfig['asset']
  if (a.version !== 1 || a.kind !== 'bridge-face' || a.frame !== 'LOCAL_NED' || a.axes !== 'EAST_UP_SOUTH') fail('asset semantics')
  id(a.id); id(a.revision)
  const origin = record(a.origin, ['latitudeDeg', 'longitudeDeg', 'ellipsoidHeightM'], 'origin') as unknown as InspectionConfig['asset']['origin']
  geodeticToEcef(origin)
  bounded(origin.ellipsoidHeightM, -500, 10000, 'origin height')
  if (!Array.isArray(a.centerM) || a.centerM.length !== 3) fail('asset center')
  const centerM = a.centerM.map((n) => { bounded(n, -8, 8, 'asset center'); return n }) as SensorVector
  bounded(a.widthM, .2, 6, 'asset width'); bounded(a.heightM, .2, 5, 'asset height'); bounded(a.registrationSigmaM, .001, .1, 'registration uncertainty')
  if (centerM[2] + a.heightM / 2 > 0 || centerM[2] - a.heightM / 2 < -4.5) fail('asset vertical extent')
  const asset: InspectionConfig['asset'] = { version: 1, id: a.id, revision: a.revision, kind: 'bridge-face', frame: 'LOCAL_NED', axes: 'EAST_UP_SOUTH', origin: { latitudeDeg: origin.latitudeDeg, longitudeDeg: origin.longitudeDeg, ellipsoidHeightM: origin.ellipsoidHeightM }, centerM, widthM: a.widthM, heightM: a.heightM, registrationSigmaM: a.registrationSigmaM }
  bounded(c.standOffM, .8, 5, 'stand-off'); bounded(c.speedMps, .05, .6, 'speed')
  const cl = record(c.clearance, ['minSeparationM', 'bodyRadiusM', 'positionBoundM', 'assetMotionBoundM', 'brakingAccelerationMps2', 'reactionMs'], 'clearance') as unknown as InspectionConfig['clearance']
  bounded(cl.minSeparationM, .2, 2, 'minimum separation'); bounded(cl.bodyRadiusM, .22, 1, 'body radius'); bounded(cl.positionBoundM, .05, .5, 'position bound'); bounded(cl.assetMotionBoundM, .05, .5, 'asset motion bound'); bounded(cl.brakingAccelerationMps2, .1, 2, 'braking acceleration'); bounded(cl.reactionMs, 80, 500, 'reaction time')
  const q = record(c.quality, ['maxGsdM', 'maxBlurPx', 'minAssetFraction', 'maxPoseSigmaM', 'maxAttitudeSigmaRad', 'maxStationOffsetM'], 'quality') as unknown as InspectionConfig['quality']
  bounded(q.maxGsdM, .001, .1, 'GSD'); bounded(q.maxBlurPx, .1, 2, 'blur'); bounded(q.minAssetFraction, .05, .95, 'asset fraction'); bounded(q.maxPoseSigmaM, .01, cl.positionBoundM, 'pose sigma'); bounded(q.maxAttitudeSigmaRad, .001, .2, 'attitude sigma'); bounded(q.maxStationOffsetM, .05, .5, 'station offset')
  bounded(c.exposureTimeUs, 10, 10000, 'exposure'); if (!Number.isInteger(c.exposureTimeUs)) fail('exposure integer')
  const power = record(c.power, ['availableWh', 'hoverW', 'reservePercent'], 'power') as unknown as InspectionConfig['power']
  bounded(power.availableWh, .1, 1000, 'available power'); bounded(power.hoverW, 100, 2000, 'hover power'); bounded(power.reservePercent, 26, 80, 'power reserve')
  const camera = createCalibratedCamera(c.calibration, c.heldOut), calibration = camera.calibration
  const quaternion = calibration.extrinsics.quaternionWxyz
  const desired = [.5, .5, .5, .5]
  if (Math.min(Math.hypot(...quaternion.map((n, i) => n - desired[i]!)), Math.hypot(...quaternion.map((n, i) => n + desired[i]!))) > 1e-6 || Math.hypot(...camera.originBodyM) > cl.bodyRadiusM) fail('fixed forward camera and contained lever required')
  if (calibration.output.width * calibration.output.height > 65536) fail('image pixel budget')
  const depth = c.standOffM - camera.originBodyM[0]
  if (depth < camera.report.minDepthM || depth > camera.report.maxDepthM) fail('stand-off outside calibrated depth coverage')
  if (!Array.isArray(c.stations) || c.stations.length < 1 || c.stations.length > 3) fail('station budget')
  const ids = new Set<string>()
  const stationInputs: InspectionConfig['stations'] = []
  const stations = c.stations.map(rawStation => {
    const s = record(rawStation, ['id', 'uM', 'vM'], 'station') as unknown as InspectionConfig['stations'][number]
    id(s.id)
    if (ids.has(s.id)) fail('duplicate station'); ids.add(s.id)
    bounded(s.uM, -asset.widthM / 2, asset.widthM / 2, 'station U'); bounded(s.vM, -asset.heightM / 2, asset.heightM / 2, 'station V')
    stationInputs.push({ id: s.id, uM: s.uM, vM: s.vM })
    const assetPointM = inspectionAssetPoint(asset, s.uM, s.vM)
    return { id: s.id, uM: s.uM, vM: s.vM, assetPointM, vehiclePositionM: [assetPointM[0] - c.standOffM, assetPointM[1], assetPointM[2]] as SensorVector }
  })
  const rallyM: SensorVector = [0, 0, stations[0]!.vehiclePositionM[2]]
  const tasks: MissionTask[] = [{ id: 'takeoff', kind: 'takeoff', positionM: rallyM, timeoutMs: 15000, next: `station-${stations[0]!.id}` }]
  for (let i = 0; i < stations.length; i++) {
    const s = stations[i]!
    tasks.push({ id: `station-${s.id}`, kind: 'waypoint', positionM: s.vehiclePositionM, timeoutMs: 12000, next: `capture-${s.id}` })
    tasks.push({ id: `capture-${s.id}`, kind: 'loiter', positionM: s.vehiclePositionM, durationMs: 1000, timeoutMs: 5000, next: i + 1 < stations.length ? `station-${stations[i + 1]!.id}` : 'return' })
  }
  tasks.push({ id: 'return', kind: 'return', timeoutMs: 15000, next: 'land' }, { id: 'land', kind: 'land', positionM: [0, 0, 0], timeoutMs: 15000 })
  const mission: MissionPlan = { version: 1, id: c.id, frame: 'LOCAL_NED', altitude: 'ORIGIN_RELATIVE_DOWN', terrain: 'FLAT_ORIGIN_PLANE', origin: { ...asset.origin }, fence: { radiusM: 12, minDownM: -4.5 }, rallyM, power: { availableWh: power.availableWh, hoverW: power.hoverW, reservePercent: power.reservePercent }, start: 'takeoff', speedMps: c.speedMps, tasks }
  const validated = validateMission(mission)
  const inflatedClearanceM = cl.minSeparationM + cl.bodyRadiusM + cl.positionBoundM + cl.assetMotionBoundM + c.speedMps * cl.reactionMs / 1000 + c.speedMps ** 2 / (2 * cl.brakingAccelerationMps2)
  let previous: SensorVector = [0, 0, 0], minimumPlannedSeparationM = Infinity
  for (const task of tasks) {
    const next = task.kind === 'return' ? rallyM : 'positionM' in task ? task.positionM : previous
    minimumPlannedSeparationM = Math.min(minimumPlannedSeparationM, inspectionSegmentSeparation(asset, previous, next))
    // The south-side policy excludes behind-face approaches, including launch and landing.
    if (previous[0] >= asset.centerM[0] || next[0] >= asset.centerM[0]) fail('route leaves outward face half-space')
    previous = next
  }
  if (minimumPlannedSeparationM < inflatedClearanceM) fail('route clearance including launch, return and landing')
  const config: InspectionConfig = {
    version: 1, id: c.id, asset, stations: stationInputs, standOffM: c.standOffM, speedMps: c.speedMps,
    clearance: { minSeparationM: cl.minSeparationM, bodyRadiusM: cl.bodyRadiusM, positionBoundM: cl.positionBoundM, assetMotionBoundM: cl.assetMotionBoundM, brakingAccelerationMps2: cl.brakingAccelerationMps2, reactionMs: cl.reactionMs },
    quality: { maxGsdM: q.maxGsdM, maxBlurPx: q.maxBlurPx, minAssetFraction: q.minAssetFraction, maxPoseSigmaM: q.maxPoseSigmaM, maxAttitudeSigmaRad: q.maxAttitudeSigmaRad, maxStationOffsetM: q.maxStationOffsetM },
    exposureTimeUs: c.exposureTimeUs,
    power: { availableWh: power.availableWh, hoverW: power.hoverW, reservePercent: power.reservePercent },
    calibration: structuredClone(calibration),
    heldOut: structuredClone(c.heldOut),
  }
  return { version: 1, config, stations, inflatedClearanceM, minimumPlannedSeparationM, mission: validated.plan, assumptions: ['Synthetic or operator-declared registration, never authenticated physical asset geometry.', 'Fixed south-facing rectangular bridge face, east/up face axes and fixed WGS84 LOCAL_NED origin.', 'Clearance applies to every straight planned segment with body radius, declared position/motion envelopes, reaction and braking.', 'Camera uses held-out calibration; physical camera, thermal radiometry and field inspection accuracy remain unverified.', 'Power reserve uses bounded mission timeout budget; abort inhibits modeled outputs without a controlled emergency landing.'] }
}
