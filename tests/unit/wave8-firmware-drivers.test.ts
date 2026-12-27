import { describe, expect, test } from 'bun:test'
import { parseEventCatalog } from '../../resources/functions/drone/drivers/event-descriptions'
import { parseGimbalOutput } from '../../resources/functions/drone/drivers/gimbal'
import { createDriverProtocol } from '../../resources/functions/drone/drivers/protocol'
import { createSerialStream } from '../../resources/functions/drone/drivers/serial-stream'
import { createAutopilotSession } from '../../resources/functions/drone/drivers/session'
import { createVehicleEventLog } from '../../resources/functions/drone/drivers/vehicle-events'
import { decodeDatagram, encodeFrame, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import vectors from '../fixtures/drivers/wire.json'

describe('Wave 8 Chunk 3: firmware, MAVLink, drivers and transports', () => {
  test('W8-3.9 & W8-3.11: configureGimbal ignores foreign COMMAND_ACK(512) and provisionSigning validates preconditions', async () => {
    let now = 0
    let seq = 0
    const sent: { id: number, payload: Uint8Array }[] = []
    const protocol = createDriverProtocol({
      driver: 'px4',
      kind: 'sitl',
      systemId: 1,
      componentId: 1,
      now: () => now,
      transmit(id, payload) { if (id !== 0) sent.push({ id, payload: payload.slice() }) },
    })
    const deliver = (id: number, payload: Uint8Array) => protocol.receive(decodeDatagram(encodeFrameV2(id, payload, seq++ % 256, 1, 1))[0]!)
    const heartbeat = () => deliver(0, Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3))
    const ack = (command: number, result = 0, targetSystem = 245, targetComponent = 191) => {
      const p = new Uint8Array(10)
      new DataView(p.buffer).setUint16(0, command, true)
      p[2] = result
      p.set([targetSystem, targetComponent], 8)
      deliver(77, p)
    }

    // W8-3.11: provisionSigning rejects before discovery without creating candidate signer
    const badKey = new Uint8Array(32).fill(0x5A)
    await expect(protocol.provisionSigning({ key: badKey, linkId: 1, timestamp: () => 1n })).rejects.toMatchObject({ code: 'unavailable' })

    heartbeat()
    const discovered = protocol.discover()
    const version = decodeDatagram(Uint8Array.fromHex(vectors.packets.version))[0]!.payload.slice()
    new DataView(version.buffer).setBigUint64(0, 8204n | 16n | 32n, true)
    deliver(148, version)
    ack(512)
    await discovered
    sent.length = 0

    // Claim gimbal: foreign GCS gets COMMAND_ACK(512, denied) while our readback succeeds
    const claim = protocol.claimGimbal()
    const freeControl = new Uint8Array(13); freeControl.set([1, 0, 0], 8)
    deliver(281, freeControl)
    ack(512)
    await new Promise(resolve => setTimeout(resolve, 0))
    ack(1001)
    // Foreign client rejected ack for 512 must be ignored
    ack(512, 4, 255, 190)
    const heldControl = new Uint8Array(13); heldControl.set([1, 245, 191], 8)
    deliver(281, heldControl)
    expect((await claim).held).toBe(true)
  })

  test('W8-3.13 & W8-3.14: vehicle event log splits wraparound requests and ignores duplicate reset 411', () => {
    const make411 = (seq: number, reset = false) => ({
      version: 2 as const,
      sequence: 0,
      signed: false,
      id: 411,
      systemId: 1,
      componentId: 1,
      payload: Uint8Array.of(seq & 255, seq >>> 8, reset ? 1 : 0),
    })
    const make410 = (seq: number) => {
      const p = new Uint8Array(53)
      const v = new DataView(p.buffer)
      v.setUint32(0, 100, true)
      v.setUint32(4, 1000, true)
      v.setUint16(8, seq, true)
      p[10] = 0; p[11] = 0; p[12] = 6
      return { version: 2 as const, sequence: 0, signed: false, id: 410, systemId: 1, componentId: 1, payload: p }
    }

    // Duplicate reset after event 0 arrived must not mark 0 missing
    const log1 = createVehicleEventLog()
    log1.receive(make411(0, true), 100)
    log1.receive(make410(0), 110)
    log1.receive(make411(0, true), 120)
    log1.receive(make410(1), 130)
    expect(log1.counts().waiting).toBe(0)
    expect(log1.counts().lost).toBe(0)

    // Wraparound missing [65535, 0] must split into two monotonic requests
    const requests: Array<{ first: number, last: number }> = []
    const log2 = createVehicleEventLog(payload => {
      const view = new DataView(payload.buffer, payload.byteOffset)
      requests.push({ first: view.getUint16(0, true), last: view.getUint16(2, true) })
    })
    log2.receive(make411(65534, false), 200)
    log2.receive(make410(1), 210) // gap: 65535 and 0 missing
    log2.tick(300, true)
    log2.tick(301, true)
    expect(requests).toEqual([
      { first: 65535, last: 65535 },
      { first: 0, last: 0 },
    ])
  })

  test('W8-3.15: parseEventCatalog strips ANSI/control characters from event name and group', () => {
    const json = JSON.stringify({
      version: 2,
      components: {
        1: {
          namespace: 'px4',
          event_groups: {
            'arm\x1B[31m\ncheck': {
              events: {
                1: { name: 'evt\x1B[2J\r\x07ok', message: 'hello' },
              },
            },
          },
        },
      },
    })
    const events = parseEventCatalog(new TextEncoder().encode(json))
    const def = events.get(0x1000001)!
    expect(def.name).toBe('evt ok')
    expect(def.group).toBe('arm check')
  })

  test('W8-3.17: session blocks ArduPilot SITL setpoints before heartbeat or outside guided mode', () => {
    let clock = 100
    const written: Uint8Array[] = []
    const session = createAutopilotSession(
      { driver: 'ardupilot', kind: 'sitl', now: () => clock },
      undefined,
      { available: () => true, write: bytes => written.push(bytes) },
    )
    // Before heartbeat: send must not transmit
    session.send({ kind: 'velocity', velocity: { north: 1, east: 0, down: 0 }, reason: 'pre-hb' })
    expect(written).toHaveLength(0)

    // Heartbeat in manual mode (custom_mode = 0)
    const hbManual = new Uint8Array(9); hbManual.set([2, 3, 128, 4, 3], 4)
    session.receive(decodeDatagram(encodeFrameV2(0, hbManual, 0, 1, 1))[0]!, 100)
    session.send({ kind: 'velocity', velocity: { north: 1, east: 0, down: 0 }, reason: 'manual' })
    expect(written).toHaveLength(0)

    // Heartbeat in guided mode (custom_mode = 4) allows velocity setpoint
    const hbGuided = new Uint8Array(9)
    new DataView(hbGuided.buffer).setUint32(0, 4, true)
    hbGuided.set([2, 3, 128, 4, 3], 4)
    clock = 140
    session.receive(decodeDatagram(encodeFrameV2(0, hbGuided, 2, 1, 1))[0]!, 140)
    session.send({ kind: 'velocity', velocity: { north: 1, east: 0, down: 0 }, reason: 'guided' })
    expect(written).toHaveLength(1)
  })

  test('W8-3.18 & W8-3.19: serial-stream clamps durationMs and parseGimbalOutput validates ranges and v1 payloads', () => {
    let clock = 100
    const stream = createSerialStream({ driver: 'ardupilot', now: () => clock })
    const hb = new Uint8Array(9); hb.set([2, 3, 128, 4, 3], 4)
    stream.push(encodeFrame(0, hb, 0, 1, 1))
    clock = 50 // reversed clock at close
    stream.close('stopped')
    expect(stream.report().durationMs).toBeGreaterThanOrEqual(0)

    const v1Payload = new Uint8Array(16)
    const v1View = new DataView(v1Payload.buffer)
    v1View.setUint32(0, 100, true)
    v1View.setFloat32(4, 10, true)
    v1View.setFloat32(8, -20, true)
    v1View.setFloat32(12, 30, true)
    const parsedV1 = parseGimbalOutput({ version: 1, sequence: 0, signed: false, id: 265, systemId: 1, componentId: 1, payload: v1Payload })
    expect(parsedV1.northYawDeg).toBeNull()

    const badPitch = new Uint8Array(20)
    new DataView(badPitch.buffer).setFloat32(8, 250, true)
    expect(() => parseGimbalOutput({ version: 2, sequence: 0, signed: false, id: 265, systemId: 1, componentId: 1, payload: badPitch })).toThrow('Invalid gimbal output')
  })
})
