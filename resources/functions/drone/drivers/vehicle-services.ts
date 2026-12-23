import { createHash } from 'node:crypto'
import type { MavlinkFrame } from '../mavlink'
import type { AutopilotDriverId } from './profiles'
import type { AutopilotProtocol, DriverOperationOptions } from './protocol'
import { messageView } from './messages'

/** One log on the vehicle. `modifiedAtS` is Unix time, or null when the vehicle had no clock. */
export interface DriverLog { id: number, sizeBytes: number, modifiedAtS: number | null }
/**
 * The autopilot's boot clock against this process's monotonic clock. Add `offsetMs` to a local time
 * to get vehicle time. The true offset is within `uncertaintyMs` of it, however uneven the link delay is.
 */
export interface DriverClockOffset { offsetMs: number, uncertaintyMs: number, samples: number, measuredAtMs: number }

export const vehicleServiceLimits = Object.freeze({ logs: 1024, logPacketBytes: 90, logWindowPackets: 256, logReadBytes: 262_144, clockSamples: 8 })

/** ArduPilot numbers logs from 1 and PX4 from 0. */
export const firstLogId = (driver: AutopilotDriverId) => driver === 'ardupilot' ? 1 : 0

export function logListPayload(first: number, last: number, system: number, component: number) {
  const bytes = new Uint8Array(6), v = new DataView(bytes.buffer)
  v.setUint16(0, first, true); v.setUint16(2, last, true); bytes.set([system, component], 4)
  return bytes
}
export function logDataPayload(id: number, offset: number, count: number, system: number, component: number) {
  const bytes = new Uint8Array(12), v = new DataView(bytes.buffer)
  v.setUint32(0, offset, true); v.setUint32(4, count, true); v.setUint16(8, id, true); bytes.set([system, component], 10)
  return bytes
}
export function parseLogEntry(frame: MavlinkFrame) {
  const v = messageView(frame), time = v.getUint32(0, true)
  return { count: v.getUint16(10, true), log: { id: v.getUint16(8, true), sizeBytes: v.getUint32(4, true), modifiedAtS: time === 0 ? null : time } satisfies DriverLog }
}
export function parseLogData(frame: MavlinkFrame) {
  const v = messageView(frame), count = v.getUint8(6)
  if (count > vehicleServiceLimits.logPacketBytes) throw new Error('Log packet exceeds its data field')
  return { offset: v.getUint32(0, true), id: v.getUint16(4, true), data: frame.payload.subarray(7, 7 + count) }
}

export function clockRequestPayload(localNs: bigint) {
  const bytes = new Uint8Array(16); new DataView(bytes.buffer).setBigInt64(8, localNs, true); return bytes
}
/** `vehicleNs` is zero in a request, including one the autopilot sends for its own use. */
export function parseClock(frame: MavlinkFrame) {
  const v = messageView(frame)
  return { vehicleNs: v.getBigInt64(0, true), localNs: v.getBigInt64(8, true) }
}

/**
 * Reads a whole listed log in bounded pieces. `write` receives each verified piece in order, so an
 * interrupted copy can continue from the last written offset with `fromByte`.
 */
export async function downloadVehicleLog(protocol: Pick<AutopilotProtocol, 'readLog'>, log: DriverLog, write: (bytes: Uint8Array, offset: number) => void | Promise<void>, options: DriverOperationOptions & { fromByte?: number } = {}) {
  const from = options.fromByte ?? 0
  if (!Number.isInteger(from) || from < 0 || from > log.sizeBytes) throw new RangeError('Log copy must continue inside the log')
  const hash = createHash('sha256')
  for (let offset = from; offset < log.sizeBytes;) {
    const bytes = await protocol.readLog(log.id, offset, Math.min(vehicleServiceLimits.logReadBytes, log.sizeBytes - offset), options)
    hash.update(bytes)
    await write(bytes, offset)
    offset += bytes.length
  }
  return { id: log.id, fromByte: from, sizeBytes: log.sizeBytes, receivedSha256: hash.digest('hex') }
}
