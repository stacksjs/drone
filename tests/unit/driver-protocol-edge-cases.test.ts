import { describe, expect, it } from 'bun:test'
import { createCorrectionReader } from '../../resources/functions/drone/drivers/corrections'
import { describeVehicleEvent, eventCatalogLimits, parseEventCatalog } from '../../resources/functions/drone/drivers/event-descriptions'
import { parseGimbalAttitude } from '../../resources/functions/drone/drivers/gimbal'
import { parameterResponsePrefix, parseParameter } from '../../resources/functions/drone/drivers/messages'
import { samePlan } from '../../resources/functions/drone/drivers/mission-items'
import { parameterValueProblem } from '../../resources/functions/drone/drivers/parameter-metadata'
import { fenceRegions } from '../../resources/functions/drone/drivers/plan-items'
import { createDriverProtocol } from '../../resources/functions/drone/drivers/protocol'
import { createAutopilotSession } from '../../resources/functions/drone/drivers/session'
import { createMavlinkSigning } from '../../resources/functions/drone/drivers/signing'
import { createVehicleEventLog } from '../../resources/functions/drone/drivers/vehicle-events'
import { parseFileEntries, parseFileReply } from '../../resources/functions/drone/drivers/vehicle-files'
import { createMavlinkStreamDecoder, decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import vectors from '../fixtures/drivers/wire.json'

describe('Wave 4 MAVLink and driver protocol hardening', () => {
  it('skips signed envelopes with extra incompatibility bits when signing is inactive', () => {
    const inner = encodeFrameV2(0, Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3), 1, 1, 1)
    const outer = new Uint8Array(10 + inner.length + 2 + 13)
    outer.set([0xFD, inner.length, 0x03, 0, 2, 1, 1, 0, 0, 0])
    outer.set(inner, 10)
    expect(decodeDatagram(outer)).toEqual([])
  })

  it('resets stream decoder recovery state after a valid frame so unsupported frames skip cleanly', () => {
    const skipped: number[] = []
    const decoder = createMavlinkStreamDecoder(undefined, { onSkippedFrame: f => skipped.push(f.sequence) })
    const valid = encodeFrameV2(0, Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3), 1, 1, 1)
    const bad = valid.slice()
    bad[bad.length - 1]! ^= 0xFF
    const unsupported = new Uint8Array(10 + 4 + 2)
    unsupported.set([0xFD, 4, 0, 0, 77, 1, 1, 30, 0, 0]) // ATTITUDE (id=30), unsupported
    const combined = new Uint8Array(bad.length + valid.length + unsupported.length)
    combined.set(bad, 0)
    combined.set(valid, bad.length)
    combined.set(unsupported, bad.length + valid.length)
    const frames = decoder.push(combined)
    expect(frames.length).toBe(1)
    expect(skipped).toEqual([77])
  })

  it('accepts unindexed 0xFFFF PARAM_VALUE on PX4 and float32-rounded INT32_MAX on ArduPilot c-cast', () => {
    const makeParam = (id: string, type: number, wireIndex: number, writeVal: (v: DataView) => void) => {
      const payload = new Uint8Array(25)
      const view = new DataView(payload.buffer)
      writeVal(view)
      view.setUint16(4, 10, true)
      view.setUint16(6, wireIndex, true)
      payload.set(new TextEncoder().encode(id), 8)
      payload[24] = type
      return decodeDatagram(encodeFrameV2(22, payload, 1, 1, 1))[0]!
    }
    const px4Unindexed = makeParam('TEST_PARAM', 9, 0xFFFF, v => v.setFloat32(0, 1.5, true))
    expect(parseParameter(px4Unindexed, 'bytewise', 'px4', true)).toMatchObject({ id: 'TEST_PARAM', index: null, value: 1.5 })
    expect(() => parseParameter(px4Unindexed, 'bytewise', 'px4')).toThrow('Invalid parameter count/index')

    const arduMaxInt32 = makeParam('INT_MAX_P', 6, 0, v => v.setFloat32(0, 2147483647, true))
    expect(parseParameter(arduMaxInt32, 'c-cast', 'ardupilot')).toMatchObject({ id: 'INT_MAX_P', type: 6, value: 2147483648 })
  })

  it('rejects out-of-range SYS_STATUS battery percentages before updating telemetry cadence', () => {
    let clock = 100
    const session = createAutopilotSession(
      { driver: 'px4', kind: 'telemetry-only', now: () => clock },
      undefined,
      { available: () => true, write: () => {} },
    )
    const hb = new Uint8Array(9)
    hb[4] = 2; hb[5] = 12; hb[7] = 4; hb[8] = 3
    expect(session.receive(decodeDatagram(encodeFrameV2(0, hb, 0, 1, 1))[0]!, 100)).toBe(true)
    clock = 200
    const badSys = new Uint8Array(31)
    badSys[30] = 120 // out-of-range battery percentage (> 100)
    expect(session.receive(decodeDatagram(encodeFrameV2(1, badSys, 1, 1, 1))[0]!, 200)).toBe(false)
    expect(session.telemetryWindow().systemStatus.frames).toBe(0)
  })

  it('never offers . and .. from MAVLink FTP directory listings', () => {
    const dot = new TextEncoder().encode('D.\0')
    const dotdot = new TextEncoder().encode('D..\0')
    expect(parseFileEntries(dot)).toEqual({ count: 1, files: [] })
    expect(parseFileEntries(dotdot)).toEqual({ count: 1, files: [] })
    // ArduCopter opens every listing with both. They count towards the next offset but are never offered.
    expect(parseFileEntries(new TextEncoder().encode('D.\0\0D..\0\0Fa\t1\0\0'))).toEqual({ count: 3, files: [{ name: 'a', kind: 'file', sizeBytes: 1 }] })
    for (const file of ['F.\t1\0', 'F..\t1\0']) expect(() => parseFileEntries(new TextEncoder().encode(file))).toThrow('Invalid directory entry')
  })

  it('supports signed negative enum keys and nested <profile> tags in event catalogs', () => {
    const catalogJson = JSON.stringify({
      version: 2,
      components: {
        1: {
          namespace: 'px4',
          enums: {
            mode_t: {
              type: 'int8_t',
              entries: { '-1': { description: 'unknown mode' }, '0': { description: 'ok' } },
            },
          },
          event_groups: {
            default: {
              events: {
                1: {
                  name: 'nested_test',
                  message: 'Mode {1} <profile name="!dev">outer <profile name="!dev">inner</profile> tail</profile>',
                  arguments: [{ type: 'mode_t' }],
                },
              },
            },
          },
        },
      },
    })
    const events = parseEventCatalog(new TextEncoder().encode(catalogJson))
    const args = new Uint8Array(40)
    new DataView(args.buffer).setInt8(0, -1)
    const described = describeVehicleEvent({ events }, { id: 0x1000001, arguments: args })
    expect(described?.message).toBe('Mode unknown mode outer inner tail')
  })

  it('does not falsely abort setDate on continuous in-flight SYSTEM_TIME broadcasts', async () => {
    const today = Date.UTC(2026, 11, 24, 12)
    const report = (unixMs: number) => {
      const p = new Uint8Array(12)
      new DataView(p.buffer).setBigUint64(0, BigInt(unixMs) * 1000n, true)
      p[8] = 1
      return p
    }
    let now = 0
    const protocol = createDriverProtocol({ driver: 'ardupilot', kind: 'sitl', systemId: 1, componentId: 1, now: () => now, transmit() {} })
    const deliver = (id: number, payload: Uint8Array) => protocol.receive(decodeDatagram(encodeFrameV2(id, payload, 0, 1, 1))[0]!)
    const heartbeat = () => deliver(0, Uint8Array.of(0, 0, 0, 0, 2, 3, 0, 4, 3))
    const ack = () => {
      const p = new Uint8Array(10)
      new DataView(p.buffer).setUint16(0, 512, true)
      p.set([245, 191], 8)
      deliver(77, p)
    }
    heartbeat()
    const discovered = protocol.discover()
    const version = decodeDatagram(Uint8Array.fromHex(vectors.packets.version))[0]!.payload.slice()
    new DataView(version.buffer).setBigUint64(0, 8204n | 131072n, true)
    deliver(148, version)
    ack()
    await discovered

    const setting = protocol.setDate(today)
    deliver(2, report(0))
    ack()
    await new Promise(resolve => setTimeout(resolve, 0))
    // Five pre-existing stale broadcasts arrive before retry 1.
    for (let i = 0; i < 5; i++) deliver(2, report(today - 86_400_000 + i * 10))
    now += 500
    heartbeat()
    protocol.tick()
    deliver(2, report(today + 505))
    expect(await setting).toEqual({ unixMs: today + 505, changed: true })
  })

  it('disables MavlinkSigner permanently on close so zeroed keys never sign or verify', () => {
    const key = new Uint8Array(32).fill(7)
    const signer = createMavlinkSigning({ key, linkId: 1, timestamp: () => 10_000_000n })
    const packet = encodeFrameV2(0, Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3), 1, 1, 1, signer)
    expect(signer.verify(packet)).toBe(true)
    signer.close?.()
    expect(signer.fault).toBe('Signing session closed')
    expect(() => signer.sign(packet.subarray(0, -13))).toThrow('closed')
    expect(signer.verify(packet)).toBe(false)
    // A frame forged with an all-zero key must also be rejected after close.
    const zeroSigner = createMavlinkSigning({ key: new Uint8Array(32), linkId: 2, timestamp: () => 10_000_001n })
    const forged = encodeFrameV2(0, Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3), 2, 1, 1, zeroSigner)
    expect(signer.verify(forged)).toBe(false)
  })

  it('normalizes gimbal attitude quaternions, preserves final event retry window, and enforces parameter/plan/FTP/RTCM bounds', () => {
    // 0.991-norm quaternion at 90 deg pitch must still resolve near 90 deg, not 79.1 deg.
    const payload = new Uint8Array(49)
    const view = new DataView(payload.buffer)
    const s = 0.991 * Math.SQRT1_2
    view.setFloat32(4, s, true) // w
    view.setFloat32(12, s, true) // y
    payload[48] = 1
    const att = parseGimbalAttitude({ version: 2, sequence: 1, signed: false, id: 285, systemId: 1, componentId: 1, payload })
    expect(att.pitchDeg).toBeCloseTo(90, 2)

    // Vehicle event log gives attempt 3 a full retryMs response window before giving up.
    let requests = 0
    const log = createVehicleEventLog(() => { requests++ })
    const ev = (seq: number) => {
      const p = new Uint8Array(53)
      const dv = new DataView(p.buffer)
      dv.setUint32(0, 100, true)
      dv.setUint16(8, seq, true)
      p[12] = 6
      return { version: 2 as const, sequence: seq, signed: false, id: 410, systemId: 1, componentId: 1, payload: p }
    }
    log.receive(ev(0), 0)
    log.receive(ev(2), 10) // sequence 1 missing
    log.tick(10, true) // attempt 1
    log.tick(510, true) // attempt 2
    log.tick(1010, true) // attempt 3
    expect(requests).toBe(3)
    log.tick(1035, true) // 25 ms after attempt 3: must still be waiting
    expect(log.counts().waiting).toBe(1)
    log.receive(ev(1), 1200)
    expect(log.counts().lost).toBe(0)

    // Signed Int32 bitmask with sign bit declared accepts -2147483648 and rejects undeclared bits.
    const desc = { id: 'SYS_MASK', type: 6 as const, default: 0, minimum: null, maximum: null, units: null, summary: null, group: null, rebootRequired: false, readOnly: false, volatile: false, values: [], bits: [{ index: 0, description: 'a' }, { index: 31, description: 'sign' }] }
    expect(parameterValueProblem(desc, -2147483648)).toBeNull()
    expect(parameterValueProblem(desc, -1)).not.toBeNull()

    // parameterResponsePrefix accepts printable ASCII names with '-' and '.'.
    const paramPayload = new Uint8Array(25)
    paramPayload.set(new TextEncoder().encode('SYS-A.1'), 8)
    expect(parameterResponsePrefix({ version: 2, sequence: 0, signed: false, id: 22, systemId: 1, componentId: 1, payload: paramPayload })).toBe('SYS-A.1')

    // PX4 stores a waypoint's acceptance radius but not its pass radius, which it always answers as 0.
    const wp = { command: 16 as const, frame: 6 as const, latitudeDeg: 37.5, longitudeDeg: -122.1, altitudeM: 20, holdSeconds: 0, acceptanceRadiusM: 2, passRadiusM: 0, yawDeg: null }
    expect(samePlan([{ ...wp, passRadiusM: 5 }], [wp], 'px4')).toBe(true)
    expect(samePlan([{ ...wp, acceptanceRadiusM: 5 }], [wp], 'px4')).toBe(false)

    // fenceRegions rejects circle radius > 100 km.
    expect(() => fenceRegions([{ latitudeDeg: 37.5, longitudeDeg: -122.1, command: 5003, frame: 5, value: 150_000, altitudeM: 0 }])).toThrow('100 km')

    // RTCM reader rejects oversized chunks, and FTP parseFileReply rejects 0-byte NAKs.
    expect(() => createCorrectionReader().push(new Uint8Array(65_537))).toThrow('65536')
    const nakPayload = new Uint8Array(254)
    nakPayload[6] = 129
    nakPayload[7] = 0
    expect(() => parseFileReply({ version: 2, sequence: 0, signed: false, id: 110, systemId: 1, componentId: 1, payload: nakPayload })).toThrow('empty')

    // Event catalog rejects oversized templates.
    const oversized = new TextEncoder().encode(JSON.stringify({
      version: 2,
      components: { '1': { namespace: 'px4', event_groups: { default: { events: { '1': { name: 'big', message: 'a'.repeat(eventCatalogLimits.maxTemplateChars + 1) } } } } } },
    }))
    expect(() => parseEventCatalog(oversized)).toThrow('Invalid event description')
  })
})
