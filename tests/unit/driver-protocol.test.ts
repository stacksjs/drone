import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import vectors from '../fixtures/drivers/wire.json'
import { decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'

test('MAVLink 2 protocol packets match independent pymavlink fixtures with extension truncation', () => {
  for (const [name, hex] of Object.entries(vectors.packets)) {
    if (name === 'signedHeartbeat') continue
    const frames = decodeDatagram(Uint8Array.fromHex(hex)), frame = frames[0]!
    expect(frames.length).toBe(1)
    expect(frame.version).toBe(2)
    expect(frame.sequence).toBe(11)
    expect(encodeFrameV2(frame.id, frame.payload, 11, frame.systemId, frame.componentId).toHex()).toBe(hex)
  }
})

import { createMavlinkSigning } from '../../resources/functions/drone/drivers/signing'
import { syntheticSurveyItems, verifySyntheticSurvey } from '../../resources/functions/drone/drivers/synthetic-survey'
import { commandPayload, locationCommandPayload, readParameterPayload, setParameterPayload, missionCountPayload, missionAckPayload, signingSetupPayload, waypointPayload } from '../../resources/functions/drone/drivers/messages'
import type { AutopilotDriverId } from '../../resources/functions/drone/drivers/profiles'
import { createDriverProtocol } from '../../resources/functions/drone/drivers/protocol'

const packet = (name: keyof typeof vectors.packets) => decodeDatagram(Uint8Array.fromHex(vectors.packets[name]))[0]!
const waypoint = { command: 16 as const, frame: 6 as const, latitudeDeg: 0.001, longitudeDeg: 0.002, altitudeM: 10, yawDeg: 90 }
test('protocol message builders agree with external wire vectors, including driver-specific integer bytes', () => {
  const cases: [keyof typeof vectors.packets, number, Uint8Array][] = [
    ['command', 76, commandPayload(511, [32, 200000], 1, 1)], ['read', 20, readParameterPayload('TEST_INT', 1, 1)],
    ['setCast', 23, setParameterPayload('TEST_INT', 42, 6, 'c-cast', 1, 1)], ['setBytes', 23, setParameterPayload('TEST_INT', 42, 6, 'bytewise', 1, 1)],
    ['count', 44, missionCountPayload(2, 1, 1)], ['request', 51, missionCountPayload(0, 1, 1)],
    ['missionAck', 47, missionAckPayload(0, 1, 1)], ['item', 73, waypointPayload(waypoint, 0, 1, 1)],
    ['setupSigning', 256, signingSetupPayload(Uint8Array.from({ length: 32 }, (_, i) => i), 1000000n, 1, 1)],
  ]
  for (const [name, id, payload] of cases) expect(encodeFrameV2(id, payload, 11).toHex()).toBe(vectors.packets[name])
})
test('strict signing verifies the independent pymavlink vector, refuses tamper, replay, unsigned and stale clocks', () => {
  const key = Uint8Array.from({ length: 32 }, (_, i) => i), timestamp = () => 1000000n
  const sign = () => createMavlinkSigning({ key, linkId: 7, timestamp })
  const bytes = Uint8Array.fromHex(vectors.packets.signedHeartbeat), verifier = sign()
  expect(decodeDatagram(bytes)).toEqual([])
  expect(decodeDatagram(bytes, verifier).length).toBe(1)
  expect(decodeDatagram(bytes, verifier)).toEqual([])
  const f = decodeDatagram(bytes, sign())[0]!
  expect(encodeFrameV2(f.id, f.payload, 11, 1, 1, sign()).toHex()).toBe(vectors.packets.signedHeartbeat)
  const altered = bytes.slice(); altered[altered.length - 1]! ^= 1
  expect(decodeDatagram(altered, sign())).toEqual([])
  expect(decodeDatagram(Uint8Array.fromHex(vectors.packets.ack), sign())).toEqual([])
  expect(decodeDatagram(bytes, createMavlinkSigning({ key, linkId: 7, timestamp: () => 8000001n }))).toEqual([])
  let at = 1000000n
  const reversed = createMavlinkSigning({ key, linkId: 7, timestamp: () => at })
  expect(decodeDatagram(bytes, reversed).length).toBe(1)
  at--; expect(decodeDatagram(bytes, reversed)).toEqual([])
})
function session(driver: AutopilotDriverId = 'ardupilot') {
  let now = 0, seq = 0
  const sent: { id: number, payload: Uint8Array }[] = []
  const protocol = createDriverProtocol({ driver, kind: 'sitl', systemId: 1, componentId: 1, now: () => now, transmit(id, payload) { sent.push({ id, payload: payload.slice() }) } })
  function deliver(id: number, payload: Uint8Array, system = 1, component = 1) { protocol.receive(decodeDatagram(encodeFrameV2(id, payload, seq++ % 256, system, component))[0]!) }
  function heartbeat() { const hb = new Uint8Array(9); hb.set([2, driver === 'ardupilot' ? 3 : 12, 0, 4, 3], 4); deliver(0, hb) }
  function ack(command = 511, result = 0, target = 245) { const p = packet('ack').payload.slice(); new DataView(p.buffer).setUint16(0, command, true); p[2] = result; p[8] = target; deliver(77, p) }
  async function discover(bits = 8196n) {
    heartbeat()
    const result = protocol.discover(), version = packet('version').payload.slice()
    new DataView(version.buffer).setBigUint64(0, bits, true)
    deliver(148, version); ack(512)
    return result
  }
  function advance(to: number) { while (now < to) { now = Math.min(to, now + 500); heartbeat(); protocol.tick() } }
  function value(n: number, type = 6, id = 'TEST_INT') {
    const p = packet(driver === 'ardupilot' ? 'valueCast' : 'valueBytes').payload.slice(), v = new DataView(p.buffer)
    p.fill(0, 8, 24); p.set(new TextEncoder().encode(id), 8); p[24] = type
    if (driver === 'ardupilot' || type === 9) v.setFloat32(0, n, true); else v.setInt32(0, n, true)
    deliver(22, p)
  }
  return { protocol, sent, deliver, heartbeat, ack, discover, advance, value, setTime(t: number) { now = t } }
}
test('capability discovery requires matching heartbeat, MAVLink2 and both version and command acknowledgement', async () => {
  const s = session()
  await expect(s.protocol.sendCommand(511, [32, 200000])).rejects.toMatchObject({ code: 'unavailable' })
  const c = await s.discover()
  expect(c.parameterEncoding).toBe('c-cast'); expect(c.encodingEvidence).toBe('explicit-driver-profile'); expect(c.missionInt).toBe(true)
  const px = session('px4'); expect((await px.discover()).parameterEncoding).toBe('bytewise')
  const unsupported = session(); await expect(unsupported.discover(4n)).rejects.toMatchObject({ code: 'invalid-response' })
  const ambiguous = session(); await expect(ambiguous.discover(8196n | 16n | 131072n)).rejects.toMatchObject({ code: 'invalid-response' })
})
test('acknowledged commands filter targets, retry confirmations, serialize and wait for final progress result', async () => {
  const s = session(); await s.discover()
  const result = s.protocol.setMessageRate(32, 5)
  expect(s.sent.filter(p => p.id === 76).at(-1)!.payload).toEqual(commandPayload(511, [32, 200000], 1, 1))
  await expect(s.protocol.readParameter('TEST_INT')).rejects.toMatchObject({ code: 'busy' })
  s.ack(511, 0, 99); s.advance(500)
  expect(s.sent.filter(p => p.id === 76).at(-1)!.payload[32]).toBe(1)
  s.ack(511, 5); expect(s.protocol.snapshot().active!.inProgress).toBe(true)
  const sends = s.sent.filter(p => p.id === 76).length; s.advance(2500)
  expect(s.sent.filter(p => p.id === 76).length).toBe(sends)
  s.ack(); expect((await result).executionConfirmed).toBe(false)
  const rejected = s.protocol.sendCommand(123); s.ack(123, 3)
  await expect(rejected).rejects.toMatchObject({ code: 'rejected' })
})
test('timeouts and aborts quarantine ambiguous command keys, cancel locally and cannot be revived by late replies', async () => {
  const s = session(); await s.discover()
  const expired = s.protocol.sendCommand(123).catch(e => e)
  s.advance(2000)
  expect((await expired).code).toBe('timeout')
  await expect(s.protocol.sendCommand(123)).rejects.toMatchObject({ code: 'ambiguous' })
  const abort = new AbortController(), cancelled = s.protocol.sendCommand(124, [], { signal: abort.signal }).catch(e => e)
  abort.abort(); expect((await cancelled).code).toBe('cancelled')
  s.ack(124); expect(s.protocol.snapshot().active).toBeNull()
  await expect(s.protocol.sendCommand(124)).rejects.toMatchObject({ code: 'ambiguous' })
  const before = s.sent.length
  await expect(s.protocol.sendCommand(125, [], { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'cancelled' })
  expect(s.sent.length).toBe(before)
})
test('heartbeat loss, reversed time, close and changed capabilities fail the session without automatic recovery', async () => {
  for (const mode of ['loss', 'clock', 'close', 'identity'] as const) {
    const s = session(); await s.discover(); const result = s.protocol.sendCommand(123).catch(e => e)
    if (mode === 'loss') { s.setTime(1501); s.heartbeat() }
    if (mode === 'clock') { s.setTime(-1); s.protocol.tick() }
    if (mode === 'close') s.protocol.close()
    if (mode === 'identity') { const v = packet('version').payload.slice(); new DataView(v.buffer).setBigUint64(8, 999n, true); s.deliver(148, v) }
    expect((await result).code).toBe(mode === 'close' ? 'closed' : 'transport-lost')
    await expect(s.protocol.sendCommand(124)).rejects.toBeInstanceOf(Error)
  }
})
test('both parameter encodings read by ID and verify writes through explicit metadata/readback', async () => {
  for (const driver of ['ardupilot', 'px4'] as const) {
    const s = session(driver); await s.discover()
    const read = s.protocol.readParameter('TEST_INT'); s.value(42); expect((await read).value).toBe(42)
    const write = s.protocol.writeParameter('TEST_INT', 43, 6)
    expect(s.sent.at(-1)!.id).toBe(20)
    s.value(42)
    const encoded = s.sent.findLast(p => p.id === 23)!.payload
    expect(new DataView(encoded.buffer)[driver === 'px4' ? 'getInt32' : 'getFloat32'](0, true)).toBe(43)
    s.value(43); expect((await write).value).toBe(43)
    const mismatch = s.protocol.writeParameter('TEST_INT', 45, 9).catch(e => e); s.value(43)
    expect((await mismatch).code).toBe('rejected')
    await expect(s.protocol.writeParameter('TEST_INT', NaN, 6)).rejects.toThrow()
    if (driver === 'ardupilot') await expect(s.protocol.writeParameter('TEST_INT', 16777217, 6)).rejects.toThrow('precision')
  }
})
test('ArduPilot announcing an unchanged default with the wrong type neither fails the write nor confirms it', async () => {
  const s = session(); await s.discover()
  const write = s.protocol.writeParameter('TEST_INT', 1, 6)
  s.value(1); expect(s.sent.at(-2)!.id).toBe(23); expect(s.sent.at(-1)!.id).toBe(20)
  s.value(1, 9) // The announcement, as a float.
  expect(s.protocol.snapshot().active?.key).toBe('parameter:TEST_INT')
  s.value(1); expect(await write).toMatchObject({ value: 1, type: 6 })
  // It can also arrive late, during the next read or write of the same parameter.
  const read = s.protocol.readParameter('TEST_INT'); s.value(1, 9); s.value(1)
  expect((await read).type).toBe(6)
  const next = s.protocol.writeParameter('TEST_INT', 0, 6); s.value(1, 9); s.value(1); s.value(0)
  expect(await next).toMatchObject({ value: 0, type: 6 })
  // Without a correctly typed readback the write stays unconfirmed.
  const unread = s.protocol.writeParameter('TEST_INT', 0, 6).catch(e => e); s.value(0); s.value(0, 9); s.advance(5000)
  expect((await unread).code).toBe('timeout')
  // PX4 has no such announcement, so another type is still refused.
  const px4 = session('px4'); await px4.discover()
  const refused = px4.protocol.writeParameter('TEST_INT', 1, 6).catch(e => e); px4.value(1); px4.value(1, 9)
  expect((await refused).code).toBe('rejected')
})
test('mission upload/download/resume use bounded INT waypoints, request ordering and acknowledged current-item selection', async () => {
  const s = session(); await s.discover()
  const items = [waypoint, { ...waypoint, latitudeDeg: 0.003 }], upload = s.protocol.uploadMission(items)
  s.deliver(47, missionAckPayload(0, 245, 191)); expect(s.protocol.snapshot().active).not.toBeNull()
  s.deliver(51, missionCountPayload(0, 245, 191)); s.deliver(51, missionCountPayload(0, 245, 191)); s.deliver(51, missionCountPayload(1, 245, 191))
  s.deliver(47, missionAckPayload(0, 245, 191)); expect(await upload).toEqual({ count: 2, accepted: true })
  const download = s.protocol.downloadMission(); s.deliver(44, missionCountPayload(2, 245, 191))
  s.deliver(73, waypointPayload(items[1]!, 1, 245, 191)); expect(s.protocol.snapshot().active).not.toBeNull()
  s.deliver(73, waypointPayload(items[0]!, 0, 245, 191)); s.deliver(73, waypointPayload(items[1]!, 1, 245, 191))
  const received = await download; expect(received.map(i => i.command === 16 && i.latitudeDeg)).toEqual([0.001, 0.003])
  expect(s.sent.at(-1)!.id).toBe(47)
  const resume = s.protocol.resumeMission(1)
  s.ack(224); expect(s.sent.at(-1)!.id).toBe(76)
  s.deliver(42, packet('current').payload)
  expect(new DataView(s.sent.at(-1)!.payload.buffer).getUint16(28, true)).toBe(193)
  s.ack(193); expect(await resume).toEqual({ index: 1, accepted: true, executionConfirmed: false })
  await expect(s.protocol.resumeMission(2)).rejects.toThrow()
  await expect(s.protocol.uploadMission(Array.from({ length: 129 }, () => waypoint))).rejects.toThrow()
})
test('mission cancellation, count changes and unsupported items cannot commit partial plans', async () => {
  for (const mode of ['cancel', 'count', 'frame'] as const) {
    const s = session(); await s.discover(); const abort = new AbortController()
    const result = s.protocol.downloadMission({ signal: abort.signal }).catch(e => e)
    s.deliver(44, missionCountPayload(2, 245, 191))
    if (mode === 'cancel') abort.abort()
    if (mode === 'count') s.deliver(44, missionCountPayload(3, 245, 191))
    if (mode === 'frame') { const p = waypointPayload(waypoint, 0, 245, 191); p[34] = 1; s.deliver(73, p) }
    expect((await result).code).toBe(mode === 'cancel' ? 'cancelled' : 'invalid-response')
    expect(s.protocol.snapshot().knownMissionCount).toBeNull()
    await expect(s.protocol.downloadMission()).rejects.toMatchObject({ code: 'ambiguous' })
  }
})

test('unrelated parameter broadcasts do not abort named reads and empty mission transfers complete', async () => {
  const s = session(); await s.discover()
  const read = s.protocol.readParameter('TEST_INT'); s.value(1, 10, 'UNSUPPORTED')
  expect(s.protocol.snapshot().active).not.toBeNull()
  s.value(42); expect((await read).value).toBe(42)
  const upload = s.protocol.uploadMission([]); s.deliver(47, missionAckPayload(0, 245, 191)); expect((await upload).count).toBe(0)
  const download = s.protocol.downloadMission(); s.deliver(44, missionCountPayload(0, 245, 191)); expect(await download).toEqual([])
})
test('progress cannot extend the hard deadline, and uncertain resume quarantines its command stages', async () => {
  const s = session(); await s.discover(); const progress = s.protocol.sendCommand(123).catch(e => e)
  for (let i = 0; i < 60; i++) { s.ack(123, 5); s.advance((i + 1) * 500) }
  expect((await progress).code).toBe('timeout')
  const t = session(); await t.discover(); const upload = t.protocol.uploadMission([waypoint]); t.deliver(51, missionCountPayload(0, 245, 191)); t.deliver(47, missionAckPayload(0, 245, 191)); await upload
  const abort = new AbortController(), resume = t.protocol.resumeMission(0, { signal: abort.signal }).catch(e => e)
  t.ack(224); const current = packet('current').payload.slice(); new DataView(current.buffer).setUint16(0, 0, true); t.deliver(42, current)
  abort.abort(); expect((await resume).code).toBe('cancelled')
  await expect(t.protocol.sendCommand(224, [0])).rejects.toMatchObject({ code: 'ambiguous' })
  await expect(t.protocol.sendCommand(193, [1])).rejects.toMatchObject({ code: 'ambiguous' })
})

import { runDriverProtocolBench } from '../../resources/functions/drone/drivers/bench'
test('both public UDP factories complete unsigned and signed protocol round trips with a deliberately lost ACK', async () => {
  for (const driver of ['ardupilot', 'px4'] as const) {
    for (const signed of [false, true]) {
      const r = await runDriverProtocolBench({ driver, signed, dropFirstAck: true })
      expect(r.evidence).toBe('scripted-loopback-protocol-peer')
      expect(r.firmwareSitlValidated).toBe(false)
      expect(r.confirmations).toEqual([0, 1])
      expect(r.parameterBefore.value).toBe(42); expect(r.parameterAfter.value).toBe(43)
      expect(r.downloaded.map(item => item.command)).toEqual([16, 16, 22, 178, 19, 93, 21, 20]); expect(r.resume.index).toBe(1)
      expect(r.physicalFlightEnabled).toBe(false)
    }
  }
}, 60000)

import { createSocket } from 'node:dgram'
import { createArduPilotDriver, createPx4Driver } from '../../resources/functions/drone/drivers'
import { encodeFrame } from '../../resources/functions/drone/mavlink'
test('every protocol API remains receive-only on physical drivers, including after caller configuration mutation', async () => {
  for (const factory of [createArduPilotDriver, createPx4Driver]) {
    const peer = createSocket('udp4'); await new Promise<void>(resolve => peer.bind(0, '127.0.0.1', resolve))
    const options = { kind: 'telemetry-only' as 'telemetry-only' | 'sitl', listenPort: 0, sitlPort: peer.address().port }
    const d = await factory(options); options.kind = 'sitl'
    let transmitted = 0; peer.on('message', () => transmitted++)
    try {
      const hb = new Uint8Array(9); hb.set([2, d.driver === 'px4' ? 12 : 3, 0, 4, 3], 4)
      peer.send(encodeFrame(0, hb, 1, 1, 1), d.localPort, '127.0.0.1'); await Bun.sleep(25)
      for (const operation of [() => d.protocol.discover(), () => d.protocol.sendCommand(400, [1]), () => d.protocol.setMessageRate(32, 5), () => d.protocol.readMessageInterval(32), () => d.protocol.readHome(), () => d.protocol.setHome({ latitudeDeg: 1, longitudeDeg: 1, altitudeM: 1 }), () => d.protocol.listParameters(), () => d.protocol.readParameter('TEST'), () => d.protocol.writeParameter('TEST', 1, 6), () => d.protocol.uploadMission([waypoint]), () => d.protocol.downloadMission(), () => d.protocol.resumeMission(0)]) await expect(operation()).rejects.toBeInstanceOf(Error)
      await Bun.sleep(40); expect(transmitted).toBe(0); expect(d.protocol.snapshot().kind).toBe('telemetry-only')
    }
    finally { d.close(); peer.close() }
  }
})

import { command as cliCommand } from '@stacksjs/testing'
test('native Stacks conformance CLI exercises signed PX4 and rejects unknown driver profiles', async () => {
  const result = await cliCommand(['drivers:bench', '--driver', 'px4', '--signed', '--drop-first-ack']).withTimeout(60000)
  expect(result.exitCode).toBe(0)
  expect(JSON.parse(result.stdout).confirmations).toEqual([0, 1])
  expect((await cliCommand(['drivers:bench', '--driver', 'unknown']).withTimeout(60000)).exitCode).toBe(1)
}, 180000)

test('fresh responses after wire-sequence wrap cannot be suppressed by earlier completed reads', async () => {
  const s = session(); await s.discover()
  const frame = packet('valueCast')
  for (const seq of [30, 32, 34, 36]) {
    const read = s.protocol.readParameter('TEST_INT')
    s.protocol.receive({ ...frame, sequence: seq })
    expect((await read).value).toBe(42)
  }
  // Heartbeat/telemetry may consume the entire wire sequence space between transactions.
  for (let seq = 37; seq < 286; seq++) s.heartbeat()
  const fresh = s.protocol.readParameter('TEST_INT')
  s.protocol.receive({ ...frame, sequence: 30 })
  expect((await fresh).value).toBe(42)
})
test('zero-tail truncated progress means zero percent, while explicit255 means unknown', async () => {
  for (const percent of [0, 255]) {
    const s = session(); await s.discover()
    const done = s.protocol.sendCommand(123), ack = new Uint8Array(10)
    new DataView(ack.buffer).setUint16(0, 123, true); ack[2] = 5; ack[3] = percent
    s.deliver(77, ack); s.ack(123)
    expect((await done).progress).toBe(percent === 0 ? 0 : null)
  }
})
test('lost final download ACK is re-sent for final-item and empty-plan retries with bounded completion state', async () => {
  for (const count of [0, 1]) {
    const s = session(); await s.discover()
    const transfer = s.protocol.downloadMission(), response = count ? waypointPayload(waypoint, 0, 245, 191) : missionCountPayload(0, 245, 191), id = count ? 73 : 44
    if (count) s.deliver(44, missionCountPayload(1, 245, 191))
    s.deliver(id, response); await transfer
    const acknowledgements = () => s.sent.filter(p => p.id === 47).length
    expect(acknowledgements()).toBe(1)
    // The peer missed the final ACK and retries with a fresh MAVLink sequence.
    s.deliver(id, response); expect(acknowledgements()).toBe(2)
    if (count) {
      const resume = s.protocol.resumeMission(0)
      s.deliver(id, response); expect(acknowledgements()).toBe(3)
      s.ack(224); const current = packet('current').payload.slice(); new DataView(current.buffer).setUint16(0, 0, true); s.deliver(42, current); s.ack(193); await resume
    }
    const before = acknowledgements(); s.advance(10001); s.deliver(id, response)
    expect(acknowledgements()).toBe(before)
  }
})

test('transaction ACKs from wrong sources or legacy wire versions cannot satisfy a MAVLink2 operation', async () => {
  const s = session(); await s.discover(); const result = s.protocol.sendCommand(511)
  const payload = packet('ack').payload
  s.deliver(77, payload, 2, 1); s.deliver(77, payload, 1, 2)
  s.protocol.receive(decodeDatagram(encodeFrame(77, payload.subarray(0, 3), 1, 1, 1))[0]!)
  expect(s.protocol.snapshot().active).not.toBeNull()
  s.ack(); expect((await result).command).toBe(511)
})

import { parameterBytes, parseParameter } from '../../resources/functions/drone/drivers/messages'
test('bytewise uint32 NaN-shaped bits and exactly16-byte IDs survive parameter conversion', () => {
  const raw = packet('valueBytes').payload.slice()
  raw.set(parameterBytes(0x7FC00001, 5, 'bytewise')); raw[24] = 5
  raw.set(new TextEncoder().encode('ABCDEFGHIJKLMNOP'), 8)
  const f = decodeDatagram(encodeFrameV2(22, raw, 255, 1, 1))[0]!
  expect(Number.isNaN(new DataView(raw.buffer).getFloat32(0, true))).toBe(true)
  expect(parseParameter(f, 'bytewise')).toMatchObject({ id: 'ABCDEFGHIJKLMNOP', value: 2143289345, type: 5 })
  expect(readParameterPayload('ABCDEFGHIJKLMNOP', 1, 1).at(-1)).toBe(80)
  expect(() => parameterBytes(2143289345, 5, 'c-cast')).toThrow('precision')
})

test('only ArduPilot named replies admit the unsigned missing-index sentinel', async () => {
  for (const [driver, count, index, ok] of [
    ['ardupilot', 1369, 65535, true], ['ardupilot', 1, 1, false],
    ['ardupilot', 0, 65535, false], ['px4', 1369, 65535, false],
  ] as const) {
    const s = session(driver)
    await s.discover()
    const pending = s.protocol.readParameter('TEST_INT')
    const p = packet(driver === 'ardupilot' ? 'valueCast' : 'valueBytes').payload.slice()
    const view = new DataView(p.buffer)
    view.setUint16(4, count, true)
    view.setUint16(6, index, true)
    s.deliver(22, p)
    if (ok) expect(await pending).toMatchObject({ count, index: null, id: 'TEST_INT' })
    else await expect(pending).rejects.toMatchObject({ code: 'invalid-response' })
  }
})

test('ArduCopter MISSION_ITEM_INT aliases preserve altitude reference, integer coordinates and final retry ACK', async () => {
  for (const driver of ['ardupilot', 'px4'] as const) {
    for (const frame of [0, 3]) {
      const s = session(driver)
      await s.discover()
      const pending = s.protocol.downloadMission()
      s.deliver(44, missionCountPayload(1, 245, 191))
      const item = waypointPayload(waypoint, 0, 245, 191)
      item[34] = frame
      s.deliver(73, item)
      if (driver === 'px4') await expect(pending).rejects.toMatchObject({ code: 'invalid-response' })
      else {
        expect(await pending).toMatchObject([{ ...waypoint, frame: frame === 0 ? 5 : 6 }])
        const before = s.sent.length
        s.deliver(73, item)
        expect(s.sent.length).toBe(before + 1)
        expect(s.sent.at(-1)?.id).toBe(47)
      }
    }
  }
})

test('the disarmed farm fixture reserves home and alternates 9 north and 15 east transects', () => {
  const items = syntheticSurveyItems('ardupilot')
  expect(items.length).toBe(49)
  expect(items[0]).toMatchObject({ frame: 5, latitudeDeg: 1, longitudeDeg: 1, altitudeM: 10 })
  // Independent local linear scale at latitude one degree. Check every end,
  // including turn order, without calling the planner or inverse transform.
  for (let lane = 0; lane < 24; lane++) {
    const northbound = lane < 9
    const row = northbound ? lane : lane - 9
    for (const end of [0, 1]) {
      const item = items[1 + 2 * lane + end]!
      const sign = row % 2 === end ? -1 : 1
      const north = northbound ? sign * 20 : 20 - (row + 0.5) * 40 / 15
      const east = northbound ? -12 + (row + 0.5) * 24 / 9 : sign * 12
      expect(Math.abs((item.latitudeDeg - 1) * 110576 - north)).toBeLessThan(0.006)
      expect(Math.abs((item.longitudeDeg - 1) * 111305 - east)).toBeLessThan(0.006)
      expect(item).toMatchObject({ command: 16, frame: 6, altitudeM: 12 })
    }
  }
  const report = verifySyntheticSurvey('ardupilot', items)
  expect(report).toMatchObject({ areaM2: 960, lanes: 24, parcels: 2, verifiedEndpoints: 48, flightExecuted: false, photosCaptured: 0 })
  expect(report.maxHorizontalErrorM).toBeLessThan(0.008)
})

test('farm readback rejects a lost endpoint, shifted row, wrong datum and stale mission', () => {
  const items = syntheticSurveyItems('ardupilot')
  expect(() => verifySyntheticSurvey('ardupilot', items.slice(1))).toThrow()
  expect(() => verifySyntheticSurvey('ardupilot', items.slice(0, -1))).toThrow()
  expect(() => verifySyntheticSurvey('ardupilot', [...items, items[1]!])).toThrow()
  for (const change of [{ frame: 5 as const }, { altitudeM: -12 }, { latitudeDeg: items[24]!.latitudeDeg + 0.0000001 },
    { holdSeconds: 1 }, { yawDeg: null }, items[25]!]) {
    const altered = items.slice()
    altered[24] = { ...items[24]!, ...change }
    expect(() => verifySyntheticSurvey('ardupilot', altered)).toThrow('row 24')
  }
  items[0]!.altitudeM = 100
  expect(() => verifySyntheticSurvey('ardupilot', items)).toThrow('home')
})

test('retained disarmed survey readback agrees with the current planner and transfer receipt', () => {
  const report = JSON.parse(readFileSync('docs/arducopter-sitl-evidence.json', 'utf8'))
  expect(report.evidence).toBe('disarmed-arducopter-sitl-tcp')
  const { returned, accepted, ...receipt } = report.surveyTransfer
  expect(accepted).toEqual({ count: 49, accepted: true })
  const { maxHorizontalErrorM, ...actual } = verifySyntheticSurvey('ardupilot', returned)
  expect(maxHorizontalErrorM).toBeCloseTo(receipt.maxHorizontalErrorM, 7)
  expect({ ...actual, maxHorizontalErrorM: receipt.maxHorizontalErrorM }).toEqual(receipt)
})

test('PX4 row zero holds the first planned endpoint and ArduCopter reserves it for home', () => {
  const rows = syntheticSurveyItems('px4')
  expect(rows).toEqual(syntheticSurveyItems('ardupilot').slice(1))
  expect(verifySyntheticSurvey('px4', rows)).toMatchObject({ verifiedEndpoints: 48, lanes: 24, flightExecuted: false })
  expect(() => verifySyntheticSurvey('px4', syntheticSurveyItems('ardupilot'))).toThrow('count')
  expect(() => verifySyntheticSurvey('ardupilot', rows)).toThrow('count')
  expect(() => syntheticSurveyItems('unknown' as AutopilotDriverId)).toThrow()
  for (const index of [0, 47]) {
    const changed = structuredClone(rows)
    changed[index]!.longitudeDeg += 1e-7
    expect(() => verifySyntheticSurvey('px4', changed)).toThrow('row ' + index)
  }
})

test('retained PX4 SIH transfer matches the planner and distinguishes local stream configuration from remote refusal', () => {
  const report = JSON.parse(readFileSync('docs/px4-sitl-evidence.json', 'utf8'))
  expect(report).toMatchObject({
    evidence: 'disarmed-px4-sih-udp', flightSoftwareVersion: 0x011200FF,
    airframe: { id: 'SYS_AUTOSTART', value: 10040, type: 6 },
    heartbeatRate: { command: 511, result: 4 }, resume: { command: 224, result: 3 },
    silence: { fault: 'Autopilot heartbeat expired', decision: { kind: 'release' } },
    flightValidated: false, hardwareValidated: false,
  })
  expect(report.restored).toEqual(report.before)
  expect(report.changed).toEqual({ ...report.before, value: 0.25 })
  expect(report.baseline.withinFreshnessBudget).toBeFalse()
  expect(report.baseline.cadence.heartbeat.maxGapMs).toBeGreaterThan(1000)
  expect(report.configured.withinFreshnessBudget).toBeTrue()
  const { cadence } = report.configured
  expect(cadence.elapsedMs).toBeGreaterThanOrEqual(10000)
  for (const stream of [cadence.heartbeat, cadence.localPosition, cadence.systemStatus]) {
    expect(stream.frames).toBeGreaterThan(1)
    expect(stream.maxGapMs).toBeLessThanOrEqual(1000)
  }
  expect(report.observations).toHaveLength(2)
  expect(report.observations[1].timestampUs).toBeGreaterThan(report.observations[0].timestampUs)
  for (const row of report.observations) {
    expect(row.velocity).toBeTrue()
    expect(row.ageSeconds).toBeLessThan(0.5)
  }
  const { returned, accepted, ...receipt } = report.surveyTransfer
  expect(accepted).toEqual({ count: 48, accepted: true })
  const { maxHorizontalErrorM, ...actual } = verifySyntheticSurvey('px4', returned)
  expect(maxHorizontalErrorM).toBeCloseTo(receipt.maxHorizontalErrorM, 7)
  expect({ ...actual, maxHorizontalErrorM: receipt.maxHorizontalErrorM }).toEqual(receipt)
})

test('receipt stamps cannot move forward past the live clock or regress between batches', () => {
  const frame = decodeDatagram(encodeFrameV2(0, Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3), 1, 1, 1))[0]!
  for (const stamp of [NaN, Infinity, -1, 99, 201]) {
    const protocol = createDriverProtocol({
      kind: 'telemetry-only', driver: 'px4', systemId: 1, componentId: 1,
      now: () => 200, transmit() { throw new Error('unexpected output') },
    })
    protocol.receive(frame, 100)
    protocol.receive(frame, stamp)
    expect(protocol.snapshot()).toMatchObject({ fault: 'Invalid transport receipt time', lastHeartbeatAtMs: 100 })
    expect(protocol.heartbeatExpired).toBe(false)
  }
})

test('location commands match independent COMMAND_INT vectors and keep centimetre coordinates', () => {
  const home = { action: 'set-home', latitudeDeg: 47.3977418, longitudeDeg: 8.5455938, altitudeM: 488.25, altitudeReference: 'msl' } as const
  const field = { latitudeDeg: -35.3632621, longitudeDeg: 149.1652374 }
  const cases = [
    ['home', 179, locationCommandPayload(home, 'px4', 1, 1)],
    ['reposition', 192, locationCommandPayload({ action: 'reposition', ...field, altitudeM: 12.5, altitudeReference: 'home', changeMode: true }, 'ardupilot', 1, 1)],
    ['pointAt', 195, locationCommandPayload({ action: 'point-at', latitudeDeg: field.latitudeDeg, longitudeDeg: -field.longitudeDeg, altitudeM: 2, altitudeReference: 'terrain' }, 'ardupilot', 1, 1)],
  ] as const
  for (const [name, command, built] of cases) {
    expect(built.command).toBe(command)
    expect(encodeFrameV2(75, built.payload, 11).toHex()).toBe(vectors.packets[name])
  }
  // COMMAND_LONG floats cannot tell these points, about 45 cm apart, from each other.
  const east = field.longitudeDeg + 5e-6
  expect(Math.fround(east)).toBe(Math.fround(field.longitudeDeg))
  const at = (longitudeDeg: number) => new DataView(locationCommandPayload({ action: 'point-at', ...field, longitudeDeg, altitudeM: 2, altitudeReference: 'msl' }, 'px4', 1, 1).payload.buffer).getInt32(20, true)
  expect(at(east) - at(field.longitudeDeg)).toBe(50)
})

test('location commands refuse altitudes and coordinates that a firmware would silently reinterpret', async () => {
  const at = { action: 'reposition', latitudeDeg: 47, longitudeDeg: 8, altitudeM: 10 } as const
  for (const altitudeReference of ['home', 'terrain'] as const) {
    expect(() => locationCommandPayload({ ...at, altitudeReference }, 'px4', 1, 1)).toThrow('ignores the altitude frame')
    expect(locationCommandPayload({ ...at, altitudeReference }, 'ardupilot', 1, 1).payload[32]).toBe(altitudeReference === 'home' ? 3 : 10)
  }
  expect(() => locationCommandPayload({ ...at, latitudeDeg: 1e-9, longitudeDeg: 0, altitudeReference: 'msl' }, 'ardupilot', 1, 1)).toThrow('current position')
  expect(() => locationCommandPayload({ ...at, action: 'set-home', changeMode: true, altitudeReference: 'msl' }, 'px4', 1, 1)).toThrow('Only repositioning')
  for (const bad of [{ latitudeDeg: 90.1 }, { longitudeDeg: -180.1 }, { altitudeM: NaN }, { altitudeM: 10001 }])
    expect(() => locationCommandPayload({ ...at, altitudeReference: 'msl', ...bad }, 'px4', 1, 1)).toThrow(RangeError)
  const s = session('px4')
  await s.discover()
  const before = s.sent.length
  await expect(s.protocol.sendLocationCommand({ ...at, altitudeReference: 'home' })).rejects.toThrow('ignores the altitude frame')
  // This peer advertised mission integers but not COMMAND_INT.
  await expect(s.protocol.sendLocationCommand({ ...at, altitudeReference: 'msl' })).rejects.toHaveProperty('code', 'unavailable')
  expect(s.sent).toHaveLength(before)
})

test('location commands retry identical packets, share command quarantine and name the required message', async () => {
  const home = { action: 'set-home', latitudeDeg: 47, longitudeDeg: 8, altitudeM: 488, altitudeReference: 'msl' } as const
  const s = session('px4')
  await s.discover(8204n)
  expect(s.protocol.snapshot().capabilities?.commandInt).toBe(true)
  const sent = () => s.sent.filter(message => message.id === 75).map(message => message.payload.toHex())
  const accepted = s.protocol.sendLocationCommand(home)
  s.advance(1000)
  expect(sent()).toHaveLength(3)
  expect(new Set(sent()).size).toBe(1)
  s.ack(192)
  s.ack(179)
  expect(await accepted).toEqual({ command: 179, result: 0, progress: null, executionConfirmed: false })
  const refused = s.protocol.sendLocationCommand(home)
  s.ack(179, 7)
  await expect(refused).rejects.toThrow('result 7, COMMAND_LONG required')
  const long = s.protocol.sendCommand(179, [0])
  s.ack(179, 8)
  await expect(long).rejects.toThrow('result 8, COMMAND_INT required')
  const lost = s.protocol.sendLocationCommand(home).catch(error => error)
  s.advance(6000)
  expect(await lost).toHaveProperty('code', 'timeout')
  // The outcome is unknown, so the same command cannot be repeated in either form.
  await expect(s.protocol.sendCommand(179, [0])).rejects.toHaveProperty('code', 'ambiguous')
  await expect(s.protocol.sendLocationCommand(home)).rejects.toHaveProperty('code', 'ambiguous')
})
