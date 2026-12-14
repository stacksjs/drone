import type { AutopilotSessionOptions } from './session'
import type { AutopilotDriverId } from './profiles'
import { createAutopilotSession } from './session'
import { createMavlinkSigning } from './signing'
import { driverProfiles } from './profiles'
import { createMavlinkStreamDecoder } from '../mavlink'

/** One receive-only connection. A profile change or heartbeat timeout requires a new reader. */
export function createSerialStream(options: Omit<AutopilotSessionOptions, 'kind' | 'driver'> & { driver: AutopilotDriverId }) {
  const { driver, signing: signingOptions, systemId = 1, componentId = 1, now } = options
  const signing = signingOptions ? createMavlinkSigning(signingOptions) : undefined
  const decoder = createMavlinkStreamDecoder(signing)
  const session = createAutopilotSession({ kind: 'telemetry-only', driver, systemId, componentId, now }, signing, {
    available: () => false,
    write() { throw new Error('Serial telemetry has no writable transport') },
  })
  const profile = driverProfiles[driver]
  let closed = false, lastFix: number | null = null
  let heartbeatSequence: number | null = null, batterySequence: number | null = null
  let heartbeats = 0, positions = 0, batteries = 0

  function close() {
    if (!closed) {
      closed = true
      decoder.reset()
      session.close()
    }
    return false
  }

  function active() {
    if (closed) return false
    session.protocol.tick()
    return session.protocol.faulted ? close() : true
  }

  function push(chunk: Uint8Array) {
    if (!active()) return false
    for (const frame of decoder.push(chunk)) {
      if (frame.systemId !== systemId || frame.componentId !== componentId) continue
      if (frame.id === 0) {
        if (frame.payload[4] !== profile.vehicleType || frame.payload[5] !== profile.autopilotId) {
          if (heartbeatSequence !== null) return close()
          continue
        }
        if (frame.sequence === heartbeatSequence) continue
        if (!session.receive(frame)) return close()
        heartbeatSequence = frame.sequence
        heartbeats++
      }
      else if (heartbeatSequence !== null && frame.id === 1) {
        const value = new DataView(frame.payload.buffer, frame.payload.byteOffset, frame.payload.byteLength).getInt8(30)
        if (frame.sequence === batterySequence || value < -1 || value > 100) continue
        if (!session.receive(frame)) return close()
        batterySequence = frame.sequence
        batteries++
      }
      else if (heartbeatSequence !== null && frame.id === 32) {
        const payload = new DataView(frame.payload.buffer, frame.payload.byteOffset, frame.payload.byteLength)
        const bootMs = payload.getUint32(0, true)
        const advance = lastFix === null ? 1 : (bootMs - lastFix) >>> 0
        if (advance === 0 || advance >= 0x80000000 || ![4, 8, 12, 16, 20, 24].every(offset => Number.isFinite(payload.getFloat32(offset, true)))) continue
        if (!session.receive(frame)) return close()
        lastFix = bootMs
        positions++
      }
    }
    return true
  }

  return {
    active, push, close,
    read: () => active() ? session.read() : undefined,
    counters: () => ({ heartbeatSequence, batterySequence, lastFix, heartbeats, positions, batteries }),
  }
}
