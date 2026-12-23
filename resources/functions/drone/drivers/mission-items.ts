import type { MavlinkFrame } from '../mavlink'
import type { MissionWaypoint } from './messages'
import type { AutopilotDriverId } from './profiles'
import { messageView, normalizeWaypoint, parseWaypoint, waypointPayload } from './messages'

interface MissionPlace {
  /** GLOBAL_INT is above mean sea level. GLOBAL_RELATIVE_ALT_INT is above home. */
  frame: 5 | 6
  latitudeDeg: number
  longitudeDeg: number
  altitudeM: number
}
/** Climb to the altitude, then continue to the position. */
export interface MissionTakeoff extends MissionPlace { command: 22 }
export interface MissionLand extends MissionPlace { command: 21 }
/**
 * Stay at a position for a whole number of seconds. PX4 starts counting within NAV_ACC_RAD, 10 m by
 * default, so it can leave early. There, use a waypoint with holdSeconds and acceptanceRadiusM.
 */
export interface MissionHold extends MissionPlace { command: 19, holdSeconds: number }
/** Return in the way the autopilot is configured to. */
export interface MissionReturn { command: 20 }
/** Pause at the current position before the next item. */
export interface MissionDelay { command: 93, delaySeconds: number }
/** Ground speed for the items that follow. */
export interface MissionSpeed { command: 178, speedMps: number }
export type MissionItem = MissionWaypoint | MissionTakeoff | MissionLand | MissionHold | MissionReturn | MissionDelay | MissionSpeed
export type StoredMissionItem = Exclude<MissionItem, MissionWaypoint> | Required<MissionWaypoint>

type PlacedStep = MissionTakeoff | MissionLand | MissionHold
const hasPlace = (item: MissionItem): item is PlacedStep => item.command === 19 || item.command === 21 || item.command === 22

export function normalizeMissionItem(item: MissionItem): StoredMissionItem {
  if (item?.command === 16) return normalizeWaypoint(item)
  if (item?.command === 20) return { command: 20 }
  if (item?.command === 93) {
    if (!Number.isInteger(item.delaySeconds) || item.delaySeconds < 1 || item.delaySeconds > 3600) throw new RangeError('A mission delay is 1 to 3600 whole seconds')
    return { command: 93, delaySeconds: item.delaySeconds }
  }
  if (item?.command === 178) {
    const speedMps = Math.fround(item.speedMps)
    if (!(speedMps > 0 && speedMps <= 50)) throw new RangeError('Mission speed must be above 0 and at most 50 m/s')
    return { command: 178, speedMps }
  }
  if (!item || !hasPlace(item)) throw new TypeError('Unsupported mission item')
  // Coordinates and altitude follow the waypoint rules.
  const { frame, latitudeDeg, longitudeDeg, altitudeM } = normalizeWaypoint({ command: 16, frame: item.frame, latitudeDeg: item.latitudeDeg, longitudeDeg: item.longitudeDeg, altitudeM: item.altitudeM })
  const place = { frame, latitudeDeg, longitudeDeg, altitudeM }
  if (item.command !== 19) return { command: item.command, ...place }
  if (!Number.isInteger(item.holdSeconds) || item.holdSeconds < 1 || item.holdSeconds > 3600) throw new RangeError('A mission hold is 1 to 3600 whole seconds')
  return { command: 19, ...place, holdSeconds: item.holdSeconds }
}

/** ArduPilot replaces the first item with home, so any other first item would be lost without an error. */
export function missionItems(items: readonly MissionItem[], driver: AutopilotDriverId) {
  const normalized = items.map(normalizeMissionItem)
  if (driver === 'ardupilot' && normalized.length > 0 && normalized[0]!.command !== 16) throw new RangeError('ArduPilot keeps home in the first mission item. Put a waypoint there')
  return normalized
}

export function missionItemPayload(item: StoredMissionItem, seq: number, system: number, component: number) {
  if (item.command === 16) return waypointPayload(item, seq, system, component)
  const bytes = new Uint8Array(38), v = new DataView(bytes.buffer), place = hasPlace(item) ? item : null
  // Takeoff and landing leave the heading to the autopilot. A delay leaves its clock time unused.
  const params = item.command === 19
    ? [item.holdSeconds, 0, 0, 0]
    : item.command === 93
      ? [item.delaySeconds, -1, -1, -1]
      : item.command === 178
        ? [1, item.speedMps, -1, 0]
        : [0, 0, 0, item.command === 20 ? 0 : Number.NaN]
  params.forEach((value, i) => v.setFloat32(i * 4, value, true))
  if (place) { v.setInt32(16, Math.round(place.latitudeDeg * 1e7), true); v.setInt32(20, Math.round(place.longitudeDeg * 1e7), true); v.setFloat32(24, place.altitudeM, true) }
  v.setUint16(28, seq, true); v.setUint16(30, item.command, true); bytes.set([system, component, place?.frame ?? 2, seq === 0 ? 1 : 0, 1, 0], 32)
  return bytes
}

/** Reads one stored item. A setting this driver cannot represent is an error, never dropped. */
export function parseMissionItem(frame: MavlinkFrame, driver: AutopilotDriverId): StoredMissionItem {
  const v = messageView(frame), command = v.getUint16(30, true)
  if (command === 16) return parseWaypoint(frame, driver)
  if (![0, 1].includes(v.getUint8(35)) || v.getUint8(36) !== 1) throw new Error('Unsupported mission current/autocontinue fields')
  const p = [0, 1, 2, 3].map(i => v.getFloat32(i * 4, true)) as [number, number, number, number], wire = v.getUint8(34)
  const plain = (supported: boolean) => { if (!supported) throw new Error(`Mission item ${command} uses settings this driver does not support`) }
  if (command === 20 || command === 93 || command === 178) {
    // ArduPilot leaves the frame at zero for items without a position.
    if (wire !== 2 && !(driver === 'ardupilot' && wire === 0)) throw new Error(`Unsupported mission item frame ${wire}`)
    if (command === 20) { plain(p.every(value => value === 0)); return { command } }
    if (command === 93) { plain(p[1] === -1 && p[2] === -1 && p[3] === -1); return normalizeMissionItem({ command, delaySeconds: p[0] }) }
    plain(p[0] === 1 && p[2] === -1 && p[3] === 0)
    return normalizeMissionItem({ command, speedMps: p[1] })
  }
  if (command !== 19 && command !== 21 && command !== 22) throw new Error(`Unsupported mission item ${command}`)
  const coordinate = driver === 'ardupilot' && wire === 0 ? 5 : driver === 'ardupilot' && wire === 3 ? 6 : wire
  const place = { frame: coordinate as 5 | 6, latitudeDeg: v.getInt32(16, true) / 1e7, longitudeDeg: v.getInt32(20, true) / 1e7, altitudeM: v.getFloat32(24, true) }
  if (command === 19) {
    // ArduCopter has no radius here and always answers with its default clockwise direction.
    plain(p[1] === 0 && (p[2] === 0 || (driver === 'ardupilot' && p[2] === 1)) && p[3] === 0)
    return normalizeMissionItem({ command, ...place, holdSeconds: p[0] })
  }
  // ArduPilot does not keep a heading: takeoff reads back 0 and landing its default direction.
  plain(p[0] === 0 && p[1] === 0 && p[2] === 0 && (Number.isNaN(p[3]) || (driver === 'ardupilot' && p[3] === (command === 21 ? 1 : 0))))
  return normalizeMissionItem({ command, ...place })
}
