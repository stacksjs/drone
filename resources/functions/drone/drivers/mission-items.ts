import type { MavlinkFrame } from '../mavlink'
import type { MissionFrame, MissionWaypoint } from './messages'
import type { AutopilotDriverId } from './profiles'
import { messageView, normalizeWaypoint, parseWaypoint, storedMissionFrame, waypointPayload } from './messages'

interface MissionPlace {
  frame: MissionFrame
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
/** Fly whole circles around a position. PX4 has no such mission item. */
export interface MissionTurns extends MissionPlace { command: 18, turns: number, radiusM: number, direction: 'clockwise' | 'counterclockwise' }
/** Point the camera, or the aircraft without a gimbal, at a place until the next `197`. */
export interface MissionLookAt extends MissionPlace { command: 195 }
/** Stop pointing at a place. */
export interface MissionLookAhead { command: 197 }
/**
 * Go back to an item of this plan by its index. Two repeats fly that part three times in all. Afterwards
 * the plan continues after the jump. On ArduPilot, index 0 is home and cannot be a target.
 */
export interface MissionJump { command: 177, toIndex: number, repeats: number }
/** Take a photo each time this distance has been flown. Zero stops. */
export interface MissionPhotoDistance { command: 206, distanceM: number, photoAtStart?: boolean }
/**
 * Take a number of photos. Several need an interval. A single one needs a sequence number that no other
 * item in the plan uses, so that the camera can ignore a repeated request.
 */
export interface MissionPhotos { command: 2000, photos: number, intervalSeconds?: number, sequence?: number }
/** Return in the way the autopilot is configured to. */
export interface MissionReturn { command: 20 }
/** Pause at the current position before the next item. */
export interface MissionDelay { command: 93, delaySeconds: number }
/** Ground speed for the items that follow. */
export interface MissionSpeed { command: 178, speedMps: number }
export type MissionItem = MissionWaypoint | MissionTakeoff | MissionLand | MissionHold | MissionReturn | MissionDelay | MissionSpeed
  | MissionTurns | MissionLookAt | MissionLookAhead | MissionJump | MissionPhotoDistance | MissionPhotos
type Defaulted = MissionWaypoint | MissionPhotoDistance | MissionPhotos
export type StoredMissionItem = Exclude<MissionItem, Defaulted> | Required<MissionWaypoint> | Required<MissionPhotoDistance> | Required<MissionPhotos>

type PlacedStep = MissionTakeoff | MissionLand | MissionHold | MissionTurns | MissionLookAt
const placed = new Set([18, 19, 21, 22, 195]), unplaced = new Set([20, 93, 177, 178, 197, 206, 2000])
const hasPlace = (item: MissionItem): item is PlacedStep => placed.has(item.command)
const whole = (value: number, least: number, most: number) => Number.isInteger(value) && value >= least && value <= most

export function normalizeMissionItem(item: MissionItem): StoredMissionItem {
  if (item?.command === 16) return normalizeWaypoint(item)
  if (item?.command === 20 || item?.command === 197) return { command: item.command }
  if (item?.command === 177) {
    if (!whole(item.toIndex, 0, 127) || !whole(item.repeats, 1, 100)) throw new RangeError('A mission jump needs an item index and 1 to 100 repeats')
    return { command: 177, toIndex: item.toIndex, repeats: item.repeats }
  }
  if (item?.command === 206) {
    const distanceM = Math.fround(item.distanceM), photoAtStart = item.photoAtStart ?? false
    if (!(distanceM >= 0 && distanceM <= 1000) || typeof photoAtStart !== 'boolean' || (distanceM === 0 && photoAtStart)) throw new RangeError('Photo distance is at most 1000 m, or 0 to stop')
    return { command: 206, distanceM, photoAtStart }
  }
  if (item?.command === 2000) {
    const { photos } = item, intervalSeconds = Math.fround(item.intervalSeconds ?? 0), sequence = item.sequence ?? 0
    if (!whole(photos, 1, 65_535) || (photos === 1 ? intervalSeconds !== 0 || !whole(sequence, 1, 65_535) : !(intervalSeconds > 0 && intervalSeconds <= 3600) || sequence !== 0))
      throw new RangeError('One photo needs a sequence number. Several need an interval of at most 3600 s')
    return { command: 2000, photos, intervalSeconds, sequence }
  }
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
  if (item.command === 18) {
    // ArduPilot keeps both numbers in one byte each. Above 255 m it would round the radius.
    if (!whole(item.turns, 1, 255) || !whole(item.radiusM, 1, 255) || !['clockwise', 'counterclockwise'].includes(item.direction)) throw new RangeError('Turns and their radius are 1 to 255, in whole turns and metres')
    return { command: 18, ...place, turns: item.turns, radiusM: item.radiusM, direction: item.direction }
  }
  if (item.command !== 19) return { command: item.command, ...place }
  if (!Number.isInteger(item.holdSeconds) || item.holdSeconds < 1 || item.holdSeconds > 3600) throw new RangeError('A mission hold is 1 to 3600 whole seconds')
  return { command: 19, ...place, holdSeconds: item.holdSeconds }
}

/** Checks a whole plan before any of it is sent, because each firmware would lose or refuse some of it. */
export function missionItems(items: readonly MissionItem[], driver: AutopilotDriverId) {
  const normalized = items.map(normalizeMissionItem)
  if (driver === 'ardupilot' && normalized.length > 0 && normalized[0]!.command !== 16) throw new RangeError('ArduPilot keeps home in the first mission item. Put a waypoint there')
  const photos = new Set<number>()
  let jumps = 0
  normalized.forEach((item, index) => {
    if (driver === 'px4' && item.command === 18) throw new RangeError('PX4 has no mission item for turns')
    if (driver === 'px4' && 'frame' in item && item.frame === 11) throw new RangeError('PX4 has no terrain altitude in missions')
    if (item.command === 2000 && item.photos === 1) {
      if (photos.has(item.sequence)) throw new RangeError('Each single photo needs its own sequence number')
      photos.add(item.sequence)
    }
    if (item.command !== 177) return
    // The smallest ArduPilot boards count repeats for 15 jumps.
    if (++jumps > 15) throw new RangeError('A mission holds at most 15 jumps')
    const target = normalized[item.toIndex]
    if (!target || target.command === 177 || (driver === 'ardupilot' && item.toIndex === 0)) throw new RangeError(`Item ${index} must jump to another item of this plan`)
  })
  return normalized
}

function itemParams(item: Exclude<StoredMissionItem, MissionWaypoint>): [number, number, number, number] {
  switch (item.command) {
    case 18: return [item.turns, 0, item.direction === 'clockwise' ? item.radiusM : -item.radiusM, 0]
    case 19: return [item.holdSeconds, 0, 0, 0]
    // A delay leaves its clock time unused.
    case 93: return [item.delaySeconds, -1, -1, -1]
    case 177: return [item.toIndex, item.repeats, 0, 0]
    case 178: return [1, item.speedMps, -1, 0]
    case 206: return [item.distanceM, 0, item.photoAtStart ? 1 : 0, 0]
    case 2000: return [0, item.intervalSeconds, item.photos, item.sequence]
    // Takeoff and landing leave the heading to the autopilot.
    case 21: case 22: return [0, 0, 0, Number.NaN]
    default: return [0, 0, 0, 0]
  }
}

export function missionItemPayload(item: StoredMissionItem, seq: number, system: number, component: number) {
  if (item.command === 16) return waypointPayload(item, seq, system, component)
  const bytes = new Uint8Array(38), v = new DataView(bytes.buffer), place = hasPlace(item) ? item : null
  itemParams(item).forEach((value, i) => v.setFloat32(i * 4, value, true))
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
  if (unplaced.has(command)) {
    // ArduPilot leaves the frame at zero for items without a position.
    if (wire !== 2 && !(driver === 'ardupilot' && wire === 0)) throw new Error(`Unsupported mission item frame ${wire}`)
    // Nothing here has a position, so anything stored in those fields is a setting we would drop.
    plain(v.getInt32(16, true) === 0 && v.getInt32(20, true) === 0 && v.getFloat32(24, true) === 0)
    if (command === 20 || command === 197) { plain(p.every(value => value === 0)); return { command } }
    if (command === 177) { plain(p[2] === 0 && p[3] === 0); return normalizeMissionItem({ command, toIndex: p[0], repeats: p[1] }) }
    if (command === 206) { plain(p[1] === 0 && (p[2] === 0 || p[2] === 1) && p[3] === 0); return normalizeMissionItem({ command, distanceM: p[0], photoAtStart: p[2] === 1 }) }
    if (command === 2000) { plain(p[0] === 0); return normalizeMissionItem({ command, photos: p[2], intervalSeconds: p[1], sequence: p[3] }) }
    if (command === 93) { plain(p[1] === -1 && p[2] === -1 && p[3] === -1); return normalizeMissionItem({ command, delaySeconds: p[0] }) }
    plain(p[0] === 1 && p[2] === -1 && p[3] === 0)
    return normalizeMissionItem({ command: 178, speedMps: p[1] })
  }
  if (!placed.has(command)) throw new Error(`Unsupported mission item ${command}`)
  const place = { frame: storedMissionFrame(wire, driver), latitudeDeg: v.getInt32(16, true) / 1e7, longitudeDeg: v.getInt32(20, true) / 1e7, altitudeM: v.getFloat32(24, true) }
  if (command === 195) { plain(p.every(value => value === 0)); return normalizeMissionItem({ command, ...place }) }
  if (command === 18) {
    plain(p[1] === 0 && p[2] !== 0 && p[3] === 0)
    return normalizeMissionItem({ command, ...place, turns: p[0], radiusM: Math.abs(p[2]), direction: p[2] > 0 ? 'clockwise' : 'counterclockwise' })
  }
  if (command === 19) {
    // ArduCopter has no radius here and always answers with its default clockwise direction.
    plain(p[1] === 0 && (p[2] === 0 || (driver === 'ardupilot' && p[2] === 1)) && p[3] === 0)
    return normalizeMissionItem({ command, ...place, holdSeconds: p[0] })
  }
  // ArduPilot does not keep a heading: takeoff reads back 0 and landing its default direction.
  plain(p[0] === 0 && p[1] === 0 && p[2] === 0 && (Number.isNaN(p[3]) || (driver === 'ardupilot' && p[3] === (command === 21 ? 1 : 0))))
  return normalizeMissionItem({ command: command as 21 | 22, ...place })
}

/**
 * Whether the vehicle still stores this plan. Each firmware rounds some values and drops waypoint details
 * it has no use for, so those cannot count as an edit. ArduPilot also moves its first item with home.
 */
export function samePlan(sent: readonly StoredMissionItem[], stored: readonly StoredMissionItem[], driver: AutopilotDriverId) {
  const near = (a: number, b: number, tolerance: number) => Math.abs(a - b) <= tolerance
  const sameYaw = (a: number | null, b: number | null) => a === null || b === null ? a === b : near(((a - b) % 360 + 540) % 360, 180, 0.01)
  return sent.length === stored.length && sent.every((item, index) => {
    const other = stored[index]!
    if (driver === 'ardupilot' && index === 0) return other.command === 16
    if (item.command !== other.command) return false
    if ('altitudeM' in item !== 'altitudeM' in other || ('altitudeM' in item && 'altitudeM' in other && !near(item.altitudeM, other.altitudeM, 0.011))) return false
    if (item.command === 16 && other.command === 16) {
      const place = (waypoint: typeof item) => JSON.stringify([waypoint.frame, waypoint.latitudeDeg, waypoint.longitudeDeg])
      if (place(item) !== place(other)) return false
      if (driver === 'ardupilot') return Math.floor(item.holdSeconds) === Math.floor(other.holdSeconds)
      // PX4 has no pass radius: it stores the other three values and answers 0 for this one.
      return item.holdSeconds === other.holdSeconds && item.acceptanceRadiusM === other.acceptanceRadiusM && sameYaw(item.yawDeg, other.yawDeg)
    }
    return JSON.stringify({ ...item, altitudeM: 0 }) === JSON.stringify({ ...other, altitudeM: 0 })
  })
}
