import type { Decision, FlightAdapter, Telemetry } from '../types'
import type { MavlinkFrame } from '../mavlink'
import type { MavlinkSigner, MavlinkSigningOptions } from './signing'
import type { AutopilotDriverId } from './profiles'
import type { AutopilotProtocol } from './protocol'
import { zero, finiteVector } from '../geometry'
import { encodeFrameV2, encodeVelocity } from '../mavlink'
import { decodeAutopilotMode, driverProfiles } from './profiles'
import { createDriverProtocol } from './protocol'
import { createCadenceWindow } from './cadence'

export interface AutopilotSessionOptions {
  driver?: AutopilotDriverId
  kind: 'sitl' | 'telemetry-only'
  systemId?: number
  componentId?: number
  now?: () => number
  /** Strict MAVLink 2 signing. Unsigned input is rejected when configured. Never log the key. */
  signing?: MavlinkSigningOptions
  /** Transactions from an earlier session whose remote outcome is unknown. */
  uncertain?: readonly string[]
}
export interface AutopilotAdapter extends FlightAdapter {
  readonly driver: AutopilotDriverId
  readonly localPort: number
  readonly protocol: AutopilotProtocol
  startTelemetryWindow(): void
  telemetryWindow(): ReturnType<ReturnType<typeof createCadenceWindow>['snapshot']>
  /** One zero setpoint per call. Caller must sustain >= 5Hz during explicit SITL preparation. */
  primeOffboard: () => { ready: boolean, reason: string }
}

/** Shared driver policy. A transport owns bytes, peer pinning, polling and resource cleanup. */
export function createAutopilotSession(options: AutopilotSessionOptions, signing: MavlinkSigner | undefined, transport: { available(): boolean, write(bytes: Uint8Array): void }) {
  const driver = options.driver ?? 'ardupilot', kind = options.kind
  if (driver !== 'ardupilot' && driver !== 'px4') throw new TypeError('Unknown autopilot driver')
  if (kind !== 'sitl' && kind !== 'telemetry-only') throw new TypeError('Unknown adapter mode')
  const profile = driverProfiles[driver], now = options.now ?? (() => performance.now())
  const systemId = options.systemId ?? 1, componentId = options.componentId ?? 1
  if (![systemId, componentId].every(id => Number.isInteger(id) && id >= 1 && id <= 255)) throw new RangeError('Invalid autopilot identity')
  let cadence = createCadenceWindow(now())
  let sequence = 0, closed = false, transportError = false, bootMs: number | null = null
  let heartbeatAt = -Infinity, positionAt = -Infinity, batteryAt = -Infinity, primeStarted = -Infinity, lastSetpointAt = -Infinity
  let telemetry: Telemetry = { position: zero(), velocity: zero(), batteryPercent: -1, positionHealthy: false, armed: false, mode: 'manual', receivedAtMs: -Infinity }
  const protocol = createDriverProtocol({ driver, kind, systemId, componentId, now, uncertain: options.uncertain, signed: signing && { latest: signing.latest, writable: () => !closed && !transportError && transport.available() }, transmit(id, payload) {
    if (closed || transportError || kind !== 'sitl' || !transport.available()) throw new Error('No writable simulator peer')
    transport.write(encodeFrameV2(id, payload, sequence++ % 256, 245, 191, signing))
  } })
  function transportLost(message?: string) { transportError = true; protocol.transportLost(message) }
  function read(): Telemetry | undefined {
    if (closed || transportError) return undefined
    telemetry = { ...telemetry, receivedAtMs: Math.min(heartbeatAt, positionAt, batteryAt), positionHealthy: kind === 'sitl' && !protocol.faulted && Number.isFinite(positionAt) }
    return structuredClone(telemetry)
  }
  function transmit(velocity: Telemetry['velocity'], timestamp = now()) {
    try {
      const frame = encodeVelocity(velocity, { sequence: sequence++ % 256, targetSystem: systemId, targetComponent: componentId, bootMs: timestamp, signing })
      transport.write(frame)
      lastSetpointAt = timestamp
    }
    catch { transportLost() }
  }
  return {
    kind, driver, read, protocol, transportLost,
    startTelemetryWindow() { cadence = createCadenceWindow(now()) },
    telemetryWindow() { return cadence.snapshot(now()) },
    // Physical transports stamp the completed read once before parsing.
    beginRead: () => kind === 'telemetry-only' ? now() : undefined,
    receive(frame: MavlinkFrame, readAt?: number): boolean {
      if (closed || transportError || frame.systemId !== systemId || frame.componentId !== componentId) return false
      if (frame.id !== 0 && !Number.isFinite(heartbeatAt)) return false
      const view = new DataView(frame.payload.buffer, frame.payload.byteOffset, frame.payload.byteLength), receivedAt = readAt ?? now()
      if (frame.id === 0 && (view.getUint8(5) !== profile.autopilotId || view.getUint8(4) !== profile.vehicleType)) return false
      let positionAdvance = true
      if (frame.id === 32) {
        // Over UDP a vehicle can restart before its heartbeat expires. In SITL its plan, message rates and
        // unfinished commands are gone, so the session ends. Reordered older packets within 1 s are not
        // treated as restarts, but must not overwrite fresher position/velocity or refresh positionAt.
        const nextBootMs = view.getUint32(0, true)
        if (![4, 8, 12, 16, 20, 24].every(offset => Number.isFinite(view.getFloat32(offset, true)))) return false
        if (kind === 'sitl') {
          if (bootMs !== null) {
            const behindMs = (bootMs - nextBootMs) | 0
            if (behindMs > 1000) { transportLost('Vehicle restarted during this session'); return false }
            if (behindMs === 0) return false
            if (behindMs > 0) positionAdvance = false
            else bootMs = nextBootMs
          }
          else bootMs = nextBootMs
        }
        else {
          const advance = bootMs === null ? 1 : (nextBootMs - bootMs) >>> 0
          if (advance === 0 || advance >= 0x80000000) return false
          bootMs = nextBootMs
        }
      }
      if (frame.id === 1) {
        const batteryPercent = view.getInt8(30)
        if (batteryPercent < -1 || batteryPercent > 100) return false
      }
      // A delayed frame can itself expire the session before the poll timer fires.
      protocol.receive(frame, readAt)
      if (protocol.faulted) return false
      if ((frame.id === 0 || Number.isFinite(heartbeatAt)) && (frame.id !== 32 || positionAdvance)) cadence.receive(frame.id, receivedAt)
      if (frame.id === 0) {
        heartbeatAt = receivedAt
        telemetry.armed = (view.getUint8(6) & 128) !== 0
        telemetry.mode = decodeAutopilotMode(driver, view.getUint32(0, true))
        if (driver === 'px4' && telemetry.mode !== 'manual' && telemetry.mode !== 'guided') primeStarted = -Infinity
      }
      else if (frame.id === 1) {
        batteryAt = receivedAt
        telemetry.batteryPercent = view.getInt8(30)
      }
      else if (frame.id === 32 && positionAdvance) {
        positionAt = receivedAt
        telemetry.position = { north: view.getFloat32(4, true), east: view.getFloat32(8, true), down: view.getFloat32(12, true) }
        telemetry.velocity = { north: view.getFloat32(16, true), east: view.getFloat32(20, true), down: view.getFloat32(24, true) }
      }
      return true
    },
    primeOffboard() {
      if (driver !== 'px4' || kind !== 'sitl') throw new Error('Offboard priming is supported only by the PX4 SITL driver')
      protocol.tick()
      const timestamp = now(), t = read()
      if (!t || protocol.faulted || !transport.available() || !Number.isFinite(timestamp) || t.receivedAtMs > timestamp
        || timestamp - t.receivedAtMs > 1000 || !finiteVector(t.position) || !finiteVector(t.velocity)
        || t.batteryPercent < 25 || t.batteryPercent > 100 || (t.mode !== 'manual' && t.mode !== 'guided')) {
        primeStarted = -Infinity
        return { ready: false, reason: 'Fresh simulator telemetry and battery reserve required' }
      }
      if (timestamp < lastSetpointAt || timestamp - lastSetpointAt > 400 || !Number.isFinite(primeStarted)) primeStarted = timestamp
      transmit(zero(), timestamp)
      return { ready: !transportError && timestamp - primeStarted >= 1500, reason: 'Stream zero-velocity setpoints before selecting PX4 Offboard' }
    },
    send(decision: Decision) {
      if (closed || transportError || kind !== 'sitl' || !transport.available() || decision.kind === 'release') return
      protocol.tick()
      if (protocol.faulted) return
      const timestamp = now()
      if (!Number.isFinite(timestamp) || timestamp < 0) { transportLost('Invalid monotonic clock timestamp'); return }
      if (!Number.isFinite(heartbeatAt) || telemetry.mode !== 'guided') return
      if (driver === 'px4' && (timestamp - lastSetpointAt > 400 || timestamp < lastSetpointAt || timestamp - primeStarted < 1500 || !Number.isFinite(primeStarted))) return
      transmit(decision.kind === 'velocity' ? decision.velocity : zero(), timestamp)
    },
    close() { if (!closed) { closed = true; protocol.close() } },
  }
}
