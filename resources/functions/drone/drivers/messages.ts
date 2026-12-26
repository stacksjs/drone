import type { AutopilotDriverId } from './profiles'
import { driverProfiles } from './profiles'
import type { MavlinkFrame } from '../mavlink'
export interface DriverCapabilities {
  driver: AutopilotDriverId
  bits: bigint
  uid: bigint
  flightSoftwareVersion: number
  missionInt: boolean
  commandInt: boolean
  fence: boolean
  rally: boolean
  parameterEncoding: 'bytewise' | 'c-cast'
  encodingEvidence: 'advertised' | 'explicit-driver-profile'
  physicalCommands: false
}
export type ParameterType = 1 | 2 | 3 | 4 | 5 | 6 | 9
export interface DriverParameter { id: string, type: ParameterType, value: number, count: number, index: number | null }
/**
 * GLOBAL_INT (5) is above mean sea level. GLOBAL_RELATIVE_ALT_INT (6) is above home. ArduPilot also has
 * GLOBAL_TERRAIN_ALT_INT (11), above its own terrain data. PX4 refuses that one.
 */
export type MissionFrame = 5 | 6 | 11
/** ArduPilot answers MISSION_ITEM_INT with the older frame numbers. */
export function storedMissionFrame(wire: number, driver?: AutopilotDriverId): MissionFrame {
  if (wire === 11 && driver !== 'ardupilot') throw new Error('Only ArduPilot stores terrain altitude')
  return (driver === 'ardupilot' ? { 0: 5, 3: 6, 10: 11 }[wire] ?? wire : wire) as MissionFrame
}
export interface MissionWaypoint {
  command: 16
  frame: MissionFrame
  latitudeDeg: number
  longitudeDeg: number
  altitudeM: number
  holdSeconds?: number
  acceptanceRadiusM?: number
  passRadiusM?: number
  yawDeg?: number | null
}
export const driverProtocolLimits = Object.freeze({ heartbeatMs: 1500, retryMs: 500, retries: 3, progressMs: 5000, operationMs: 30000, completionMs: 10000, missionItems: 128, parameters: 4096, parameterRequests: 10 })
export const messageView = (f: MavlinkFrame) => new DataView(f.payload.buffer, f.payload.byteOffset, f.payload.byteLength)
export function commandPayload(command: number, params: readonly number[], targetSystem: number, targetComponent: number, confirmation = 0) {
  if (!Number.isInteger(command) || command < 0 || command > 65535 || params.length > 7 || params.some(n => !Number.isFinite(n) || !Number.isFinite(Math.fround(n)))) throw new RangeError('Invalid COMMAND_LONG id or parameters')
  const payload = new Uint8Array(33), v = new DataView(payload.buffer)
  params.forEach((n, i) => v.setFloat32(i * 4, n, true))
  v.setUint16(28, command, true); payload.set([targetSystem, targetComponent, confirmation], 30)
  return payload
}
export interface LocationCommand {
  action: 'set-home' | 'reposition' | 'point-at'
  latitudeDeg: number
  longitudeDeg: number
  altitudeM: number
  altitudeReference: 'msl' | 'home' | 'terrain'
  /** Only repositioning can ask the simulator to leave its current mode. */
  changeMode?: boolean
}
/** Home as the autopilot reports it. Altitude is above mean sea level. */
export interface DriverHome { latitudeDeg: number, longitudeDeg: number, altitudeM: number }
export function parseHome(frame: MavlinkFrame): DriverHome {
  const v = messageView(frame), home = { latitudeDeg: v.getInt32(0, true) / 1e7, longitudeDeg: v.getInt32(4, true) / 1e7, altitudeM: v.getInt32(8, true) / 1000 }
  if (Math.abs(home.latitudeDeg) > 90 || Math.abs(home.longitudeDeg) > 180) throw new Error('Home position outside its coordinate bounds')
  return home
}
/** PX4 truncates the seventh decimal and ArduPilot stores whole centimetres. */
export function sameHome(a: DriverHome, b: DriverHome) {
  return Math.abs(Math.round((a.latitudeDeg - b.latitudeDeg) * 1e7)) <= 1 && Math.abs(Math.round((a.longitudeDeg - b.longitudeDeg) * 1e7)) <= 1 && Math.abs(a.altitudeM - b.altitudeM) <= 0.02
}
/** `intervalUs` is null when the message is off or the autopilot cannot stream it. */
export interface DriverMessageInterval { messageId: number, state: 'streaming' | 'disabled' | 'unavailable', intervalUs: number | null }
export function parseMessageInterval(frame: MavlinkFrame): DriverMessageInterval {
  const v = messageView(frame), interval = v.getInt32(0, true), messageId = v.getUint16(4, true)
  if (interval < -1) throw new Error('Invalid message interval')
  return { messageId, state: interval > 0 ? 'streaming' : interval === 0 ? 'unavailable' : 'disabled', intervalUs: interval > 0 ? interval : null }
}
const missionStates = ['unknown', 'no-mission', 'not-started', 'active', 'paused', 'complete'] as const
export interface DriverMissionProgress {
  currentIndex: number
  /** As reported. ArduPilot leaves its home item out, PX4 counts every item. */
  itemCount: number | null
  /** As reported. ArduCopter rewinds on disarm and says `active` on the ground, so check `armed` too. */
  state: typeof missionStates[number]
}
export function parseMissionProgress(frame: MavlinkFrame): DriverMissionProgress {
  // Trailing zero bytes can be missing, and older autopilots send only the index.
  const total = (frame.payload[2] ?? 0) + (frame.payload[3] ?? 0) * 256
  return { currentIndex: messageView(frame).getUint16(0, true), itemCount: total === 0 || total === 0xFFFF ? null : total, state: missionStates[frame.payload[4] ?? 0] ?? 'unknown' }
}
const locationCommands = { 'set-home': 179, 'reposition': 192, 'point-at': 195 } as const
const altitudeFrames = { msl: 0, home: 3, terrain: 10 } as const
/**
 * Integer coordinates keep about 1 cm. COMMAND_LONG floats can be off by most of a metre.
 * PX4 1.18 stores z without its frame, so only sea level altitude is unambiguous
 * there. ArduPilot reads a 0, 0 home as a request for the current position.
 */
export function locationCommandPayload(input: LocationCommand, driver: AutopilotDriverId, targetSystem: number, targetComponent: number) {
  const { action, latitudeDeg, longitudeDeg, altitudeM, altitudeReference, changeMode = false } = input
  if (!Object.hasOwn(locationCommands, action) || !Object.hasOwn(altitudeFrames, altitudeReference) || typeof changeMode !== 'boolean') throw new TypeError('Unknown location command or altitude reference')
  if (![latitudeDeg, longitudeDeg, altitudeM].every(Number.isFinite) || Math.abs(latitudeDeg) > 90 || Math.abs(longitudeDeg) > 180 || Math.abs(altitudeM) > 10000) throw new RangeError('Location command outside its coordinate bounds')
  if (driver === 'px4' && altitudeReference !== 'msl') throw new RangeError('PX4 ignores the altitude frame of COMMAND_INT. Convert the altitude to sea level first.')
  if (changeMode && action !== 'reposition') throw new TypeError('Only repositioning accepts a mode change')
  const x = Math.round(latitudeDeg * 1e7), y = Math.round(longitudeDeg * 1e7)
  if (x === 0 && y === 0) throw new RangeError('A 0, 0 location means the current position to ArduPilot')
  const command = locationCommands[action]
  const payload = new Uint8Array(35), v = new DataView(payload.buffer)
  if (action === 'reposition') {
    v.setFloat32(0, -1, true) // Default speed.
    v.setFloat32(4, changeMode ? 1 : 0, true)
    v.setFloat32(12, NaN, true) // Keep the autopilot's own heading behavior.
  }
  v.setInt32(16, x, true); v.setInt32(20, y, true); v.setFloat32(24, altitudeM, true)
  v.setUint16(28, command, true)
  payload.set([targetSystem, targetComponent, altitudeFrames[altitudeReference]], 30)
  return { command, payload }
}
export function parseCapabilities(frame: MavlinkFrame, driver: AutopilotDriverId): DriverCapabilities {
  const v = messageView(frame), bits = v.getBigUint64(0, true)
  if (!(bits & 8192n)) throw new Error('Peer does not advertise MAVLink 2')
  const bytewise = (bits & 16n) !== 0n, cast = (bits & 131072n) !== 0n
  if (bytewise && cast) throw new Error('Ambiguous parameter encoding capabilities')
  return { driver, bits, uid: v.getBigUint64(8, true), flightSoftwareVersion: v.getUint32(16, true), missionInt: (bits & 4n) !== 0n, commandInt: (bits & 8n) !== 0n, fence: (bits & 16384n) !== 0n, rally: (bits & 32768n) !== 0n, parameterEncoding: bytewise ? 'bytewise' : cast ? 'c-cast' : driverProfiles[driver].parameterEncodingFallback, encodingEvidence: bytewise || cast ? 'advertised' : 'explicit-driver-profile', physicalCommands: false }
}
export function parameterId(id: string) {
  if (typeof id !== 'string' || !/^[\x21-\x7E]{1,16}$/.test(id)) throw new RangeError('Parameter ID must be 1..16 printable ASCII characters without spaces')
  const bytes = new Uint8Array(16); bytes.set(new TextEncoder().encode(id)); return bytes
}
const ranges: Record<number, [number, number]> = { 1: [0, 255], 2: [-128, 127], 3: [0, 65535], 4: [-32768, 32767], 5: [0, 4294967295], 6: [-2147483648, 2147483647] }
export function parameterBytes(value: number, type: ParameterType, encoding: DriverCapabilities['parameterEncoding']) {
  if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value)) || (type !== 9 && (!ranges[type] || !Number.isInteger(value) || value < ranges[type]![0] || value > ranges[type]![1]))) throw new RangeError('Unsupported parameter type or out-of-range value')
  const bytes = new Uint8Array(4), v = new DataView(bytes.buffer)
  if (type === 9 || encoding === 'c-cast') {
    if (type !== 9 && Math.fround(value) !== value) throw new RangeError('Integer loses precision under C-cast parameter encoding')
    v.setFloat32(0, value, true)
  }
  else if (type === 1) v.setUint8(0, value)
  else if (type === 2) v.setInt8(0, value)
  else if (type === 3) v.setUint16(0, value, true)
  else if (type === 4) v.setInt16(0, value, true)
  else if (type === 5) v.setUint32(0, value, true)
  else v.setInt32(0, value, true)
  return bytes
}
export function parameterResponsePrefix(frame: MavlinkFrame): string | null {
  const rawId = frame.payload.subarray(8, 24), end = rawId.indexOf(0)
  const id = new TextDecoder().decode(rawId.subarray(0, end < 0 ? 16 : end))
  return /^[A-Za-z0-9_]{1,16}$/.test(id) ? id : null
}
export function parameterResponseId(frame: MavlinkFrame) {
  const rawId = frame.payload.subarray(8, 24), end = rawId.indexOf(0), id = new TextDecoder().decode(rawId.subarray(0, end < 0 ? 16 : end))
  parameterId(id)
  if (end >= 0 && rawId.subarray(end).some(n => n !== 0)) throw new Error('Malformed parameter ID padding')
  return id
}
export function parseParameter(
  frame: MavlinkFrame,
  encoding: DriverCapabilities['parameterEncoding'],
  namedDriver?: AutopilotDriverId,
  allowUnindexed = false,
): DriverParameter {
  const id = parameterResponseId(frame), v = messageView(frame)
  const type = v.getUint8(24) as ParameterType
  let value: number
  if (type === 9 || encoding === 'c-cast') value = v.getFloat32(0, true)
  else if (type === 1) value = v.getUint8(0)
  else if (type === 2) value = v.getInt8(0)
  else if (type === 3) value = v.getUint16(0, true)
  else if (type === 4) value = v.getInt16(0, true)
  else if (type === 5) value = v.getUint32(0, true)
  else if (type === 6) value = v.getInt32(0, true)
  else throw new Error('Unsupported parameter type')
  if (encoding === 'c-cast' && (type === 5 || type === 6)) {
    const maxWire = Math.fround(ranges[type]![1])
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < ranges[type]![0] || value > maxWire)
      throw new RangeError('Unsupported parameter type or out-of-range value')
  }
  else {
    parameterBytes(value, type, encoding)
  }
  const count = v.getUint16(4, true), wireIndex = v.getUint16(6, true)
  const index = (namedDriver === 'ardupilot' || allowUnindexed) && wireIndex === 0xFFFF ? null : wireIndex
  if (count === 0 || (index !== null && index >= count)) throw new Error('Invalid parameter count/index')
  return { id, type, value, count, index }
}
export function readParameterPayload(id: string, system: number, component: number) {
  const bytes = new Uint8Array(20); new DataView(bytes.buffer).setInt16(0, -1, true); bytes.set([system, component], 2); bytes.set(parameterId(id), 4); return bytes
}
export function readParameterIndexPayload(index: number, system: number, component: number) {
  const bytes = new Uint8Array(20); new DataView(bytes.buffer).setInt16(0, index, true); bytes.set([system, component], 2); return bytes
}
export function setParameterPayload(id: string, value: number, type: ParameterType, encoding: DriverCapabilities['parameterEncoding'], system: number, component: number) {
  const bytes = new Uint8Array(23); bytes.set(parameterBytes(value, type, encoding)); bytes.set([system, component], 4); bytes.set(parameterId(id), 6); bytes[22] = type; return bytes
}
/** `missionType` is 0 for the mission, 1 for the fence and 2 for rally points. */
export function missionCountPayload(count: number, system: number, component: number, missionType = 0) {
  const bytes = new Uint8Array(5); new DataView(bytes.buffer).setUint16(0, count, true); bytes.set([system, component, missionType], 2); return bytes
}
export function missionAckPayload(result: number, system: number, component: number, missionType = 0) { return new Uint8Array([system, component, result, missionType]) }
export function normalizeWaypoint(item: MissionWaypoint): Required<MissionWaypoint> {
  if (!item || item.command !== 16 || ![5, 6, 11].includes(item.frame) || ![item.latitudeDeg, item.longitudeDeg, item.altitudeM].every(Number.isFinite) || Math.abs(item.latitudeDeg) > 90 || Math.abs(item.longitudeDeg) > 180 || Math.abs(item.altitudeM) > 10000) throw new RangeError('Only bounded global NAV_WAYPOINT items are supported')
  const holdSeconds = item.holdSeconds ?? 0, acceptanceRadiusM = item.acceptanceRadiusM ?? 2, passRadiusM = item.passRadiusM ?? 0, yawDeg = item.yawDeg ?? null
  if (![holdSeconds, acceptanceRadiusM, passRadiusM].every(n => Number.isFinite(n) && n >= 0 && n <= 10000) || (yawDeg !== null && (!Number.isFinite(yawDeg) || Math.abs(yawDeg) > 360))) throw new RangeError('Invalid waypoint parameters')
  return { command: 16, frame: item.frame, latitudeDeg: Math.round(item.latitudeDeg * 1e7) / 1e7, longitudeDeg: Math.round(item.longitudeDeg * 1e7) / 1e7, altitudeM: Math.fround(item.altitudeM), holdSeconds: Math.fround(holdSeconds), acceptanceRadiusM: Math.fround(acceptanceRadiusM), passRadiusM: Math.fround(passRadiusM), yawDeg: yawDeg === null ? null : Math.fround(yawDeg) }
}
export function waypointPayload(item: MissionWaypoint, seq: number, system: number, component: number) {
  const p = normalizeWaypoint(item), bytes = new Uint8Array(38), v = new DataView(bytes.buffer)
  ;[p.holdSeconds, p.acceptanceRadiusM, p.passRadiusM, p.yawDeg ?? NaN].forEach((n, i) => v.setFloat32(i * 4, n, true))
  v.setInt32(16, Math.round(p.latitudeDeg * 1e7), true); v.setInt32(20, Math.round(p.longitudeDeg * 1e7), true); v.setFloat32(24, p.altitudeM, true)
  v.setUint16(28, seq, true); v.setUint16(30, 16, true); bytes.set([system, component, p.frame, seq === 0 ? 1 : 0, 1, 0], 32)
  return bytes
}
export function parseWaypoint(frame: MavlinkFrame, driver?: AutopilotDriverId) {
  const v = messageView(frame)
  if (![0, 1].includes(v.getUint8(35)) || v.getUint8(36) !== 1) throw new Error('Unsupported mission current/autocontinue fields')
  const yaw = v.getFloat32(12, true)
  return normalizeWaypoint({ command: v.getUint16(30, true) as 16, frame: storedMissionFrame(v.getUint8(34), driver), holdSeconds: v.getFloat32(0, true), acceptanceRadiusM: v.getFloat32(4, true), passRadiusM: v.getFloat32(8, true), yawDeg: Number.isNaN(yaw) ? null : yaw, latitudeDeg: v.getInt32(16, true) / 1e7, longitudeDeg: v.getInt32(20, true) / 1e7, altitudeM: v.getFloat32(24, true) })
}

/** SETUP_SIGNING. The payload holds the key, so only a simulator session may ever send it. */
export function signingSetupPayload(key: Uint8Array, timestamp: bigint, targetSystem: number, targetComponent: number) {
  if (!(key instanceof Uint8Array) || key.length !== 32 || timestamp < 1n || timestamp > 0xFFFFFFFFFFFFn) throw new RangeError('Signing setup needs a 32-byte key and a 48-bit timestamp')
  const payload = new Uint8Array(42)
  new DataView(payload.buffer).setBigUint64(0, timestamp, true)
  payload.set([targetSystem, targetComponent], 8)
  payload.set(key, 10)
  return payload
}
