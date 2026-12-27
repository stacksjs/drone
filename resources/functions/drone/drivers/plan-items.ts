import type { MavlinkFrame } from '../mavlink'
import type { AutopilotDriverId } from './profiles'
import { driverProtocolLimits, messageView } from './messages'

export interface DriverPosition { latitudeDeg: number, longitudeDeg: number }
/** A region the vehicle must stay inside or outside. Height is not part of a MAVLink fence. */
export type GeofenceRegion =
  | { kind: 'polygon', rule: 'stay-inside' | 'stay-outside', vertices: DriverPosition[] }
  | { kind: 'circle', rule: 'stay-inside' | 'stay-outside', center: DriverPosition, radiusM: number }
export interface RallyPoint extends DriverPosition { frame: 5 | 6, altitudeM: number }

/** One MISSION_ITEM_INT of a fence or rally plan. `value` is the vertex count or the circle radius. */
interface PlanItem extends DriverPosition { command: number, frame: 5 | 6, value: number, altitudeM: number }
const fenceCommands = { polygon: { 'stay-inside': 5001, 'stay-outside': 5002 }, circle: { 'stay-inside': 5003, 'stay-outside': 5004 } } as const
const rallyCommand = 5100

function position(input: DriverPosition): DriverPosition {
  if (!input || !Number.isFinite(input.latitudeDeg) || !Number.isFinite(input.longitudeDeg) || Math.abs(input.latitudeDeg) > 90 || Math.abs(input.longitudeDeg) > 180) throw new RangeError('Plan position outside its coordinate bounds')
  return { latitudeDeg: Math.round(input.latitudeDeg * 1e7) / 1e7, longitudeDeg: Math.round(input.longitudeDeg * 1e7) / 1e7 }
}
function budget(count: number) { if (count > driverProtocolLimits.missionItems) throw new RangeError('Plan exceeds its 128 item budget') }

/** Both firmwares refuse a polygon under three vertices. ArduPilot stores the count in one byte. */
export function fenceItems(regions: readonly GeofenceRegion[]): PlanItem[] {
  if (!Array.isArray(regions)) throw new TypeError('A fence is a list of regions')
  budget(regions.length)
  const items = regions.flatMap((region: GeofenceRegion): PlanItem[] => {
    const command = fenceCommands[region?.kind]?.[region.rule]
    if (command === undefined) throw new TypeError('Unknown fence region')
    if (region.kind === 'circle') {
      const radius = Math.fround(region.radiusM)
      if (!(radius > 0 && radius <= 100000)) throw new RangeError('A fence circle needs a radius up to 100 km')
      return [{ ...position(region.center), command, frame: 5, value: radius, altitudeM: 0 }]
    }
    if (!Array.isArray(region.vertices) || region.vertices.length < 3) throw new RangeError('A fence polygon needs at least three vertices')
    budget(region.vertices.length)
    return region.vertices.map(vertex => ({ ...position(vertex), command, frame: 5, value: region.vertices.length, altitudeM: 0 }))
  })
  budget(items.length)
  return items
}

/** Rebuilds regions from their items. A polygon that is cut short or mixed with another is refused. */
export function fenceRegions(items: readonly PlanItem[]): GeofenceRegion[] {
  const regions: GeofenceRegion[] = []
  for (let at = 0; at < items.length;) {
    const first = items[at]!, rule = first.command % 2 === 1 ? 'stay-inside' : 'stay-outside'
    if (first.command === 5003 || first.command === 5004) {
      if (!(first.value > 0 && first.value <= 100000)) throw new Error('Fence circle radius must be above 0 and at most 100 km')
      regions.push({ kind: 'circle', rule, center: position(first), radiusM: first.value }); at++
      continue
    }
    if (first.command !== 5001 && first.command !== 5002) throw new Error(`Unsupported fence item ${first.command}`)
    const part = items.slice(at, at + first.value)
    if (!Number.isInteger(first.value) || first.value < 3 || part.length !== first.value || part.some(item => item.command !== first.command || item.value !== first.value)) throw new Error('Incomplete fence polygon')
    regions.push({ kind: 'polygon', rule, vertices: part.map(position) }); at += first.value
  }
  return regions
}

/** ArduPilot stores rally altitude in whole metres and drops the rest, so a fraction is refused first. */
export function rallyItems(points: readonly RallyPoint[], driver: AutopilotDriverId): PlanItem[] {
  if (!Array.isArray(points)) throw new TypeError('A rally plan is a list of points')
  budget(points.length)
  return points.map((point: RallyPoint) => {
    if (point?.frame !== 5 && point?.frame !== 6) throw new TypeError('Rally altitude must be above sea level or above home')
    if (!Number.isFinite(point.altitudeM) || Math.abs(point.altitudeM) > 10000) throw new RangeError('Rally altitude outside its bounds')
    if (driver === 'ardupilot' && !Number.isInteger(point.altitudeM)) throw new RangeError('ArduPilot stores rally altitude in whole metres')
    return { ...position(point), command: rallyCommand, frame: point.frame, value: 0, altitudeM: Math.fround(point.altitudeM) }
  })
}
export function rallyPoints(items: readonly PlanItem[]): RallyPoint[] {
  return items.map((item) => {
    if (item.command !== rallyCommand) throw new Error(`Unsupported rally item ${item.command}`)
    if (!Number.isFinite(item.altitudeM) || Math.abs(item.altitudeM) > 10000) throw new RangeError('Rally altitude outside its bounds')
    return { ...position(item), frame: item.frame, altitudeM: item.altitudeM }
  })
}

export function planItemPayload(item: PlanItem, seq: number, missionType: 1 | 2, system: number, component: number) {
  const bytes = new Uint8Array(38), v = new DataView(bytes.buffer)
  v.setFloat32(0, item.value, true)
  v.setInt32(16, Math.round(item.latitudeDeg * 1e7), true); v.setInt32(20, Math.round(item.longitudeDeg * 1e7), true); v.setFloat32(24, item.altitudeM, true)
  v.setUint16(28, seq, true); v.setUint16(30, item.command, true); bytes.set([system, component, item.frame, 0, 1, missionType], 32)
  return bytes
}
export function parsePlanItem(frame: MavlinkFrame): PlanItem {
  const v = messageView(frame), command = v.getUint16(30, true), wire = v.getUint8(34)
  // ArduPilot answers with frames 0 and 3 in the integer message. The altitude datum is the same.
  const coordinate = wire === 0 || wire === 5 ? 5 : wire === 3 || wire === 6 ? 6 : null
  if (coordinate === null) throw new Error(`Unsupported plan item frame ${wire}`)
  const value = v.getFloat32(0, true), altitudeM = v.getFloat32(24, true), rally = command === rallyCommand
  if (!Number.isFinite(value) || !Number.isFinite(altitudeM)) throw new Error('Plan item is not finite')
  if (rally && Math.abs(altitudeM) > 10000) throw new RangeError('Rally altitude outside its bounds')
  const param2 = v.getFloat32(4, true), param3 = v.getFloat32(8, true), param4 = v.getFloat32(12, true)
  // PX4 marks the fence or rally item with the number of its current mission item, so that flag says nothing here.
  const current = v.getUint8(35), autocontinue = v.getUint8(36)
  if (!Number.isFinite(param2) || !Number.isFinite(param3) || !Number.isFinite(param4)) throw new Error('Plan item parameters are not finite')
  if (param2 !== 0 || param3 !== 0 || param4 !== 0 || (current !== 0 && current !== 1) || (autocontinue !== 0 && autocontinue !== 1)) {
    throw new Error('Plan item carries unsupported parameters or flags')
  }
  // Only rally points carry a meaningful altitude and only fences a value.
  return { ...position({ latitudeDeg: v.getInt32(16, true) / 1e7, longitudeDeg: v.getInt32(20, true) / 1e7 }), command, frame: rally ? coordinate : 5, value: rally ? 0 : value, altitudeM: rally ? altitudeM : 0 }
}
