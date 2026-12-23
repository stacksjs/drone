import type { AutopilotDriverId } from './profiles'
import type { MissionItem } from './mission-items'
import type { GeofenceRegion, RallyPoint } from './plan-items'
import { createArduPilotDriver, createPx4Driver } from './index'
import { createMavlinkSigning } from './signing'
import type { MavlinkFrame } from '../mavlink'
import { normalizeMissionItem } from './mission-items'
import { encodeFrameV2 } from '../mavlink'
import { createDriverBenchPeer } from './bench-peer'
import { driverProfiles } from './profiles'
import { messageView, missionAckPayload, missionCountPayload, parameterBytes } from './messages'

/** Scripted protocol peer, not an ArduPilot/PX4 firmware process or a flight simulator. */
export async function runDriverProtocolBench(options: { driver: AutopilotDriverId, transport?: 'udp' | 'tcp', dropFirstAck?: boolean, signed?: boolean }) {
  const { driver } = options
  if (!['ardupilot', 'px4'].includes(driver)) throw new TypeError('Choose ardupilot or px4')
  const transport = options.transport ?? 'udp'
  if (transport !== 'udp' && transport !== 'tcp') throw new TypeError('Choose udp or tcp')
  const dropFirstAck = options.dropFirstAck === true, signed = options.signed === true
  const encoding = driver === 'px4' ? 'bytewise' : 'c-cast'
  // Public conformance key. Never use this fixture key on a deployed link.
  const key = Uint8Array.from({ length: 32 }, (_, i) => i)
  const timestamp = () => BigInt(Math.floor((Date.now() - Date.UTC(2015, 0, 1)) * 100))
  const peerSigning = signed ? createMavlinkSigning({ key, linkId: 1, timestamp }) : undefined
  let sequence = 0, dropped = 0, repositions = 0, integer = 42, peerError: Error | null = null
  // One stored plan per mission type, kept as the bytes that arrived.
  const plans: Uint8Array[][] = [[], [], []]
  let staged: Uint8Array[] = [], uploadCount = 0, uploadType = 0, planId = 0, intervalUs = -1
  const home = new Uint8Array(52), tableSize = 24
  const confirmations: number[] = []
  const send = (id: number, payload: Uint8Array) => {
    peer.send(encodeFrameV2(id, payload, sequence++ % 256, 1, 1, peerSigning))
  }
  const ack = (command: number, result = 0) => { const p = new Uint8Array(10); new DataView(p.buffer).setUint16(0, command, true); p.set([result, 100], 2); p.set([245, 191], 8); send(77, p) }
  const heartbeat = () => { const p = new Uint8Array(9); p.set([2, driverProfiles[driver].autopilotId, 0, 4, 3], 4); send(0, p) }
  const value = (index = 0) => { const p = new Uint8Array(25), v = new DataView(p.buffer); p.set(parameterBytes(index === 0 ? integer : index, 6, encoding)); v.setUint16(4, tableSize, true); v.setUint16(6, index, true); p.set(new TextEncoder().encode(index === 0 ? 'BENCH_INT' : `BENCH_${index}`), 8); p[24] = 6; send(22, p) }
  /** Like the pinned firmware, only the PX4 profile gives a plan an ID. */
  const withPlan = (bytes: Uint8Array, at: number) => {
    if (driver !== 'px4') return bytes
    const p = new Uint8Array(at + 4); p.set(bytes); new DataView(p.buffer).setUint32(at, planId, true); return p
  }
  const currentItem = (index: number) => { const p = new Uint8Array(6), v = new DataView(p.buffer); v.setUint16(0, index, true); v.setUint16(2, plans[0]!.length, true); p.set([3, 1], 4); send(42, withPlan(p, 6)) }
  const store = (items: Uint8Array[]) => { plans[uploadType] = items; if (uploadType === 0) planId = items.length ? 0x1200 + items.length : 0 }
  /** ArduPilot answers with float frames, its own unused values, and no autocontinue for fences and rally points. */
  const storedItem = (bytes: Uint8Array) => {
    const item = new Uint8Array(38); item.set(bytes); item.set([245, 191], 32)
    if (driver === 'ardupilot') {
      const view = new DataView(item.buffer), command = view.getUint16(30, true)
      item[34] = item[34] === 6 ? 3 : 0
      if (item[37] !== 0) item[36] = 0
      if (command === 19) view.setFloat32(8, 1, true)
      if (command === 21 || command === 22) view.setFloat32(12, command === 21 ? 1 : 0, true)
    }
    return item
  }
  function receive(frames: MavlinkFrame[]) {
    try {
      for (const frame of frames) {
        if (frame.systemId !== 245 || frame.componentId !== 191) continue
        const p = frame.payload, v = messageView(frame)
        if (frame.id === 76) {
          const command = v.getUint16(28, true)
          if (command === 512 && v.getFloat32(0, true) === 148) {
            const version = new Uint8Array(60), vv = new DataView(version.buffer)
            vv.setBigUint64(0, 57356n | (driver === 'px4' ? 16n : 131072n), true); vv.setBigUint64(8, 48879n, true)
            send(148, version); ack(command)
          }
          else if (command === 511) {
            confirmations.push(p[32]!)
            intervalUs = v.getFloat32(4, true)
            if (dropFirstAck && dropped === 0) dropped++; else ack(command)
          }
          else if (command === 510) { const m = new Uint8Array(6), mv = new DataView(m.buffer); mv.setInt32(0, intervalUs, true); mv.setUint16(4, v.getFloat32(0, true), true); send(244, m); ack(command) }
          else if (command === 512 && v.getFloat32(0, true) === 242) { ack(command); send(242, home) }
          else if (command === 224) {
            const index = v.getFloat32(0, true)
            if (!Number.isInteger(index) || index < 0 || index >= plans[0]!.length) { ack(command, 2); continue }
            ack(command)
            currentItem(index)
          }
          else if (command === 193) ack(command)
          else ack(command, 3)
        }
        if (frame.id === 75) {
          const command = v.getUint16(28, true)
          if (command === 179) {
            const hv = new DataView(home.buffer)
            hv.setInt32(0, v.getInt32(16, true), true); hv.setInt32(4, v.getInt32(20, true), true); hv.setInt32(8, Math.round(v.getFloat32(24, true) * 1000), true)
            ack(command); continue
          }
          if (command !== 192 || v.getInt32(16, true) !== 10000 || v.getInt32(20, true) !== 20000) { ack(command, 3); continue }
          repositions++
          ack(command)
        }
        // One entry is lost on purpose, so the client has to ask for it by index.
        if (frame.id === 21) for (let index = 0; index < tableSize; index++) if (index !== 5) value(index)
        if (frame.id === 20 && v.getInt16(0, true) >= 0) { value(v.getInt16(0, true)); continue }
        if (frame.id === 20 && new TextDecoder().decode(p.subarray(4, 20)).replace(/\0.*$/, '') === 'BENCH_INT') value()
        if (frame.id === 23 && new TextDecoder().decode(p.subarray(6, 22)).replace(/\0.*$/, '') === 'BENCH_INT') {
          integer = encoding === 'bytewise' ? v.getInt32(0, true) : v.getFloat32(0, true)
          // Deliberately omit PARAM_SET echo, exercising explicit readback for both profiles.
        }
        if (frame.id === 44) {
          uploadCount = v.getUint16(0, true); uploadType = p[4] ?? 0; staged = []
          if (uploadCount > 128 || !plans[uploadType]) throw new Error('Fixture plan budget exceeded')
          if (uploadCount === 0) { store([]); send(47, missionAckPayload(0, 245, 191, uploadType)) }
          else send(51, missionCountPayload(0, 245, 191, uploadType))
        }
        if (frame.id === 73) {
          const index = v.getUint16(28, true)
          if ((p[37] ?? 0) !== uploadType) throw new Error('Fixture item belongs to another plan')
          if (index === staged.length) staged.push(storedItem(p))
          if (staged.length === uploadCount) {
            store(staged)
            const accepted = missionAckPayload(0, 245, 191, uploadType)
            send(47, uploadType === 0 ? withPlan(accepted, 4) : accepted)
          }
          else send(51, missionCountPayload(staged.length, 245, 191, uploadType))
        }
        if (frame.id === 43) {
          const type = p[2] ?? 0, count = missionCountPayload(plans[type]!.length, 245, 191, type)
          send(44, type === 0 ? withPlan(count, 5) : count)
        }
        if (frame.id === 51) { const item = plans[p[4] ?? 0]![v.getUint16(0, true)]; if (item) send(73, item) }
        if (frame.id === 47 && p[2] === 15) staged = []
      }
    }
    catch (error) { peerError = error instanceof Error ? error : new Error(String(error)) }
  }
  const peer = await createDriverBenchPeer(transport, peerSigning, receive, error => { peerError = error })
  const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 20000)
  let adapter: Awaited<ReturnType<typeof createArduPilotDriver>> | undefined
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined
  try {
    const factory = driver === 'px4' ? createPx4Driver : createArduPilotDriver
    const signing = signed ? { key, linkId: 2, timestamp } : undefined
    adapter = await factory(transport === 'tcp' ? { transport, kind: 'sitl', port: peer.port, signing } : { kind: 'sitl', listenPort: 0, sitlPort: peer.port, signing })
    peer.start(adapter.localPort); heartbeat(); heartbeatTimer = setInterval(heartbeat, 250)
    const readyDeadline = performance.now() + 5000
    while (!Number.isFinite(adapter.protocol.snapshot().lastHeartbeatAtMs)) { if (performance.now() > readyDeadline || peerError) throw peerError ?? new Error('Fixture discovery heartbeat timeout'); await Bun.sleep(10) }
    const operation = { signal: controller.signal }, protocol = adapter.protocol
    const capabilities = await protocol.discover(operation), rate = await protocol.setMessageRate(32, 5, operation), interval = await protocol.readMessageInterval(32, operation)
    const parameters = await protocol.listParameters(operation), confirmedHome = await protocol.setHome({ latitudeDeg: 0.001, longitudeDeg: 0.002, altitudeM: 10 }, operation)
    const parameterBefore = await protocol.readParameter('BENCH_INT', operation), parameterAfter = await protocol.writeParameter('BENCH_INT', 43, 6, operation)
    const missionItems: MissionItem[] = [{ command: 16, frame: 6, latitudeDeg: 0.001, longitudeDeg: 0.002, altitudeM: 10 }, { command: 16, frame: 6, latitudeDeg: 0.003, longitudeDeg: 0.004, altitudeM: 12, yawDeg: 90 },
      { command: 22, frame: 6, latitudeDeg: 0.001, longitudeDeg: 0.002, altitudeM: 10 }, { command: 178, speedMps: 2.5 }, { command: 19, frame: 6, latitudeDeg: 0.003, longitudeDeg: 0.004, altitudeM: 12, holdSeconds: 15 },
      { command: 93, delaySeconds: 5 }, { command: 21, frame: 6, latitudeDeg: 0.001, longitudeDeg: 0.002, altitudeM: 0 }, { command: 20 }]
    const uploaded = await protocol.uploadMission(missionItems, operation), downloaded = await protocol.downloadMission(operation), resume = await protocol.resumeMission(1, operation)
    const regions: GeofenceRegion[] = [
      { kind: 'polygon', rule: 'stay-inside', vertices: [{ latitudeDeg: 0, longitudeDeg: 0 }, { latitudeDeg: 0, longitudeDeg: 0.01 }, { latitudeDeg: 0.01, longitudeDeg: 0.01 }, { latitudeDeg: 0.01, longitudeDeg: 0 }] },
      { kind: 'circle', rule: 'stay-outside', center: { latitudeDeg: 0.005, longitudeDeg: 0.005 }, radiusM: 12.5 },
    ]
    const points: RallyPoint[] = [{ frame: 6, latitudeDeg: 0.002, longitudeDeg: 0.002, altitudeM: 30 }]
    const fenceUploaded = await protocol.uploadFence(regions, operation), fence = await protocol.downloadFence(operation)
    const rallyUploaded = await protocol.uploadRally(points, operation), rally = await protocol.downloadRally(operation)
    const missionAfter = await protocol.downloadMission(operation)
    const reposition = await protocol.sendLocationCommand({ action: 'reposition', latitudeDeg: 0.001, longitudeDeg: 0.002, altitudeM: 10, altitudeReference: 'msl' }, operation)
    if (peerError) throw peerError
    if (interval.intervalUs !== 200000 || parameters.length !== tableSize || parameters[5]!.id !== 'BENCH_5') throw new Error('Fixture interval or parameter table mismatch')
    if (repositions !== 1) throw new Error('Fixture COMMAND_INT was not received exactly once')
    if (JSON.stringify(downloaded) !== JSON.stringify(missionItems.map(normalizeMissionItem))) throw new Error('Fixture mission readback mismatch')
    if (!Bun.deepEquals(fence, regions) || !Bun.deepEquals(rally, points)) throw new Error('Fixture fence or rally readback mismatch')
    if (JSON.stringify(missionAfter) !== JSON.stringify(downloaded)) throw new Error('A fence or rally transfer changed the mission')
    return { evidence: 'scripted-loopback-protocol-peer' as const, driver, transport, signed, physicalFlightEnabled: false as const, firmwareSitlValidated: false as const, hardwareValidated: false as const, capabilities, rate, interval, parameterCount: parameters.length, confirmedHome, plan: protocol.snapshot().plan, confirmations, droppedAcks: dropped, parameterBefore, parameterAfter, uploaded, downloaded, fenceUploaded, fence, rallyUploaded, rally, resume, reposition }
  }
  finally { clearTimeout(timeout); if (heartbeatTimer) clearInterval(heartbeatTimer); adapter?.close(); await peer.close() }
}
