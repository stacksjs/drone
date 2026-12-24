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
 * As the autopilot reports it. For a gimbal moved by plain servos, ArduPilot has no sensor and
 * reports the angles it asked for, so this alone does not show that anything moved.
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

export function gimbalNumber(gimbal: number) {
  if (!Number.isInteger(gimbal) || gimbal < 1 || gimbal > 6) throw new RangeError('Gimbal number must be 1 to 6')
  return gimbal
}
export const gimbalCommand = 1000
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
  // Written so that NaN fails too.
  if (!(Math.abs(Math.hypot(w, x, y, z) - 1) <= 0.01)) throw new Error('Invalid gimbal attitude')
  // Without either frame flag, the older yaw lock flag decides.
  const inVehicle = (flags & 32) !== 0, inEarth = (flags & 64) !== 0
  if (inVehicle && inEarth) throw new Error('Contradictory gimbal yaw reference')
  const sine = 2 * (w * y - z * x), attitude = { gimbal: frame.payload[48] ?? 0, yawReference: inEarth || !inVehicle && (flags & 16) !== 0 ? 'north' as const : 'vehicle' as const, bootMs: view.getUint32(0, true), failureFlags: view.getUint32(32, true) }
  // Straight up or down, roll and yaw are the same turn, so report all of it as yaw.
  if (Math.abs(sine) > 0.99999) return { ...attitude, rollDeg: 0, pitchDeg: Math.sign(sine) * 90, yawDeg: degrees(Math.atan2(2 * (w * z - x * y), 1 - 2 * (x * x + z * z))) }
  return { ...attitude, rollDeg: degrees(Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y))), pitchDeg: degrees(Math.asin(sine)), yawDeg: degrees(Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))) }
}
