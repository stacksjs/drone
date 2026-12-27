import type { MavlinkFrame } from '../mavlink'
import { messageView } from './messages'

export interface GimbalTarget {
  /** Positive is up. */
  pitchDeg: number
  /** Positive is to the right. */
  yawDeg: number
  /** `north` holds a compass direction while the vehicle turns. `vehicle` turns with it. */
  yawReference: 'vehicle' | 'north'
  /** The autopilot's own number for the gimbal, 1 to 6. Defaults to 1. */
  gimbal?: number
}
/**
 * As the autopilot reports it. For a gimbal moved by plain servos there is no sensor. ArduPilot
 * reports the angles it asked for. PX4 repeats the request, even where its limits stop short of it,
 * so read `GimbalOutput` there. Neither shows that anything moved.
 */
export interface GimbalAttitude {
  gimbal: number
  rollDeg: number
  pitchDeg: number
  yawDeg: number
  yawReference: 'vehicle' | 'north'
  bootMs: number
  /** GIMBAL_DEVICE_ERROR_FLAGS. Zero when the gimbal reports no fault. */
  failureFlags: number
}

/** PX4 obeys one client at a time. Any client can take over, so this can change at any moment. */
export interface GimbalControl {
  /** Null when no client is in control. */
  holder: { systemId: number, componentId: number } | null
  /** This client is in control. Another client with the same IDs looks identical. */
  held: boolean
}
/** Where PX4 is driving the gimbal servos, after its limits and smoothing. Nothing measures the gimbal. */
export interface GimbalOutput {
  rollDeg: number
  pitchDeg: number
  /** Against the vehicle. */
  yawDeg: number
  /** The same direction against north, from the vehicle's estimated heading. */
  northYawDeg: number | null
  bootMs: number
}

export function gimbalNumber(gimbal: number) {
  if (!Number.isInteger(gimbal) || gimbal < 1 || gimbal > 6) throw new RangeError('Gimbal number must be 1 to 6')
  return gimbal
}
export const gimbalCommand = 1000
export const gimbalControlCommand = 1001
/** COMMAND_INT keeps the flags an integer. Rates are NaN, which means they are not requested. */
export function gimbalPayload(target: GimbalTarget, targetSystem: number, targetComponent: number) {
  const { pitchDeg, yawDeg, yawReference, gimbal = 1 } = target
  if (!Number.isFinite(pitchDeg) || !Number.isFinite(yawDeg) || Math.abs(pitchDeg) > 180 || Math.abs(yawDeg) > 180) throw new RangeError('Gimbal angles must be within 180 degrees')
  if (yawReference !== 'vehicle' && yawReference !== 'north') throw new TypeError('Unknown gimbal yaw reference')
  const payload = new Uint8Array(35), view = new DataView(payload.buffer)
  ;[pitchDeg, yawDeg, NaN, NaN].forEach((value, i) => view.setFloat32(i * 4, value, true))
  view.setInt32(16, yawReference === 'north' ? 16 : 0, true)
  view.setFloat32(24, gimbalNumber(gimbal), true)
  view.setUint16(28, gimbalCommand, true)
  payload.set([targetSystem, targetComponent, 0], 30)
  return payload
}

const degrees = (radians: number) => radians * 180 / Math.PI
export function parseGimbalAttitude(frame: MavlinkFrame): GimbalAttitude {
  const view = messageView(frame), flags = view.getUint16(36, true)
  const [w, x, y, z] = [4, 8, 12, 16].map(offset => view.getFloat32(offset, true)) as [number, number, number, number]
  const norm = Math.hypot(w, x, y, z)
  // Written so that NaN fails too.
  if (!(Math.abs(norm - 1) <= 0.01)) throw new Error('Invalid gimbal attitude')
  const nw = w / norm, nx = x / norm, ny = y / norm, nz = z / norm
  // Without either frame flag, the older yaw lock flag decides.
  const inVehicle = (flags & 32) !== 0, inEarth = (flags & 64) !== 0
  if (inVehicle && inEarth) throw new Error('Contradictory gimbal yaw reference')
  const sine = Math.max(-1, Math.min(1, 2 * (nw * ny - nz * nx)))
  const attitude = { gimbal: frame.payload[48] ?? 0, yawReference: inEarth || !inVehicle && (flags & 16) !== 0 ? 'north' as const : 'vehicle' as const, bootMs: view.getUint32(0, true), failureFlags: view.getUint32(32, true) }
  // Straight up or down, roll and yaw are the same turn, so report all of it as yaw.
  if (Math.abs(sine) > 0.99999) return { ...attitude, rollDeg: 0, pitchDeg: Math.sign(sine) * 90, yawDeg: degrees(Math.atan2(2 * (nw * nz - nx * ny), 1 - 2 * (nx * nx + nz * nz))) }
  return { ...attitude, rollDeg: degrees(Math.atan2(2 * (nw * nx + ny * nz), 1 - 2 * (nx * nx + ny * ny))), pitchDeg: degrees(Math.asin(sine)), yawDeg: degrees(Math.atan2(2 * (nw * nz + nx * ny), 1 - 2 * (ny * ny + nz * nz))) }
}

export function parseGimbalControl(frame: MavlinkFrame, systemId: number, componentId: number): GimbalControl {
  const holder = { systemId: frame.payload[9]!, componentId: frame.payload[10]! }
  return { holder: holder.systemId || holder.componentId ? holder : null, held: holder.systemId === systemId && holder.componentId === componentId }
}

export function parseGimbalOutput(frame: MavlinkFrame): GimbalOutput {
  // MAVLink 2 drops trailing zero bytes, which can cut the last angle short.
  const hasNorthExtension = frame.version === 2 || frame.payload.length >= 20
  const payload = new Uint8Array(20), view = new DataView(payload.buffer)
  payload.set(frame.payload.subarray(0, 20))
  const [rollDeg, pitchDeg, yawDeg, north] = [4, 8, 12, 16].map(offset => view.getFloat32(offset, true)) as [number, number, number, number]
  if (![rollDeg, pitchDeg, yawDeg].every(Number.isFinite) || Math.abs(rollDeg) > 180 || Math.abs(pitchDeg) > 180 || Math.abs(yawDeg) > 360)
    throw new Error('Invalid gimbal output')
  let northYawDeg: number | null = null
  if (hasNorthExtension && Number.isFinite(north)) {
    if (Math.abs(north) > 360) throw new Error('Invalid gimbal output')
    northYawDeg = north > 180 ? north - 360 : north < -180 ? north + 360 : north
  }
  return { rollDeg, pitchDeg, yawDeg, northYawDeg, bootMs: view.getUint32(0, true) }
}
