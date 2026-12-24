import { createSocket } from 'node:dgram'
import { expect, test } from 'bun:test'
import { decodeAutopilotMode } from '../../resources/functions/drone/drivers/profiles'
import { createArduPilotDriver, createPx4Driver } from '../../resources/functions/drone/drivers'
import { decide } from '../../resources/functions/drone/safety'
import { decodeDatagram, encodeFrame } from '../../resources/functions/drone/mavlink'

async function bind() {
  const socket = createSocket('udp4')
  await new Promise<void>(resolve => socket.bind(0, '127.0.0.1', resolve))
  return socket
}
async function port() { const s = await bind(); const p = s.address().port; s.close(); return p }
async function until(condition: () => boolean) {
  const deadline = performance.now() + 1500
  while (!condition()) { if (performance.now() > deadline) throw new Error('UDP timeout'); await Bun.sleep(10) }
}
function heartbeat(autopilot = 12, mode = 6 << 16) {
  const payload = new Uint8Array(9)
  const view = new DataView(payload.buffer)
  view.setUint32(0, mode, true)
  payload.set([2, autopilot, 129, 4, 3], 4)
  return encodeFrame(0, payload, 0, 1, 1)
}
// A live vehicle advances its boot clock. The session refuses a repeated position timestamp as a replay.
let vehicleBootMs = 0
function state() {
  const battery = new Uint8Array(31); battery[30] = 90
  const position = new Uint8Array(28); new DataView(position.buffer).setFloat32(12, -12, true)
  new DataView(position.buffer).setUint32(0, vehicleBootMs += 20, true)
  return [encodeFrame(1, battery, 1, 1, 1), encodeFrame(32, position, 2, 1, 1)]
}

test('PX4 custom modes are decoded independently of ArduPilot mode values', () => {
  expect(decodeAutopilotMode('px4', 6 << 16)).toBe('guided')
  expect(decodeAutopilotMode('px4', (4 << 16) | (5 << 24))).toBe('rtl')
  expect(decodeAutopilotMode('px4', (4 << 16) | (6 << 24))).toBe('land')
  expect(decodeAutopilotMode('px4', 4)).toBe('manual')
  expect(decodeAutopilotMode('ardupilot', 4)).toBe('guided')
  // Automatic ArduCopter modes never read as a pilot. Stabilize, Loiter and unknown numbers do.
  for (const [mode, name] of [[3, 'mission'], [6, 'rtl'], [21, 'rtl'], [27, 'rtl'], [9, 'land'], [7, 'auto'], [17, 'auto'], [18, 'auto'], [19, 'auto'], [23, 'auto'], [0, 'manual'], [5, 'manual'], [99, 'manual']] as const)
    expect(decodeAutopilotMode('ardupilot', mode)).toBe(name)
})

test('PX4 prime is explicit, finite, rate-checked and never available for hardware', async () => {
  const peer = await bind()
  const receivePort = await port()
  let now = 0
  const driver = await createPx4Driver({ kind: 'sitl', listenPort: receivePort, now: () => now })
  const packets: Uint8Array[] = []
  peer.on('message', data => packets.push(data))
  const sendState = () => { for (const data of [heartbeat(), ...state()]) peer.send(data, receivePort, '127.0.0.1') }
  try {
    expect(driver.primeOffboard().ready).toBe(false)
    sendState()
    await until(() => driver.read()?.receivedAtMs === 0)
    driver.send({ kind: 'velocity', reason: 'unprimed', velocity: { north: 1, east: 0, down: 0 } })
    await Bun.sleep(20)
    expect(packets.length).toBe(0)
    for (let step = 0; step <= 8; step++) {
      now = step * 200
      sendState()
      await Bun.sleep(5)
      expect(driver.primeOffboard().ready).toBe(step === 8)
    }
    driver.send({ kind: 'velocity', reason: 'primed', velocity: { north: 1, east: 0, down: 0 } })
    await until(() => packets.length === 10)
    const last = decodeDatagram(packets.at(-1)!)[0]!
    expect(new DataView(last.payload.buffer).getFloat32(16, true)).toBe(1)
    now += 600
    driver.send({ kind: 'velocity', reason: 'gap', velocity: { north: 1, east: 0, down: 0 } })
    await Bun.sleep(20)
    expect(packets.length).toBe(10)
    sendState(); await Bun.sleep(10)
    expect(driver.primeOffboard().ready).toBe(false)
  }
  finally { driver.close(); peer.close() }
  const hardware = await createPx4Driver({ kind: 'telemetry-only', listenPort: await port() })
  try { expect(() => hardware.primeOffboard()).toThrow('SITL') }
  finally { hardware.close() }
})

test('drivers refuse the other autopilot heartbeat and retain an immutable profile', async () => {
  const peer = await bind()
  const receivePort = await port()
  const driver = await createPx4Driver({ kind: 'sitl', listenPort: receivePort })
  try {
    peer.send(heartbeat(3, 4), receivePort, '127.0.0.1')
    for (const data of state()) peer.send(data, receivePort, '127.0.0.1')
    await Bun.sleep(25)
    expect(driver.read()?.receivedAtMs).toBe(-Infinity)
    expect(driver.driver).toBe('px4')
    peer.send(heartbeat(), receivePort, '127.0.0.1')
    for (const data of state()) peer.send(data, receivePort, '127.0.0.1')
    await until(() => Number.isFinite(driver.read()?.receivedAtMs))
    expect(driver.read()?.mode).toBe('guided')
  }
  finally { driver.close(); peer.close() }
  const ardu = await createArduPilotDriver({ kind: 'telemetry-only', listenPort: await port() })
  try { expect(ardu.driver).toBe('ardupilot'); expect(() => ardu.primeOffboard()).toThrow() }
  finally { ardu.close() }
})

test('PX4 mission and other AUTO heartbeats revoke priming even between Offboard samples', async () => {
  const peer = await bind()
  let now = 0
  const driver = await createPx4Driver({ kind: 'sitl', listenPort: 0, now: () => now })
  const packets: Uint8Array[] = []
  peer.on('message', packet => packets.push(packet))
  const receive = (mode: number) => peer.send(Buffer.concat([heartbeat(12, mode), ...state()]), driver.localPort, '127.0.0.1')
  try {
    for (let step = 0; step <= 8; step++) {
      now = step * 200
      receive(6 << 16)
      await until(() => driver.read()?.receivedAtMs === now)
      expect(driver.primeOffboard().ready).toBe(step === 8)
    }
    await until(() => packets.length === 9)
    for (const [sub, mode] of [[4, 'mission'], [3, 'auto'], [255, 'auto']] as const) {
      receive((4 << 16) | (sub << 24))
      await until(() => driver.read()?.mode === mode)
      expect(decide({ enabled: true, nowMs: now, telemetry: driver.read(), targetId: 'fixture',
        behavior: { name: 'unreachable', velocity: () => { throw new Error('Unexpected velocity') } } }))
        .toEqual({ kind: 'release', reason: 'Autopilot has control' })
      driver.send({ kind: 'hold', reason: 'automatic mode' })
      receive(6 << 16)
      await until(() => driver.read()?.mode === 'guided')
      driver.send({ kind: 'hold', reason: 'prior preparation must be invalid' })
      receive((4 << 16) | (sub << 24))
      await until(() => driver.read()?.mode === mode)
      expect(driver.primeOffboard().ready).toBeFalse()
    }
    await Bun.sleep(40)
    expect(packets).toHaveLength(9)
  }
  finally { driver.close(); peer.close() }
})

import { replayPx4Survey } from '../../resources/functions/drone/drivers/px4-survey-replay'

async function recordedFlights(): Promise<Parameters<typeof replayPx4Survey>[0]> {
  return Bun.file('docs/px4-sitl-crosshatch.json').json()
}

test('the two PX4 missions reached all endpoints with reserve but missed a metre of lane 5', async () => {
  const runs = await recordedFlights()
  const result = replayPx4Survey(runs)
  expect(result.legs.map(l => [l.endpoints, l.minimumBatteryPercent])).toEqual([[32, 48], [16, 79]])
  expect(result).toMatchObject({ plannedMetres: 720, supportedMetres: 719, photosCaptured: 0, hardwareVerified: false })
  expect(result.legs.flatMap(l => l.lanes).filter(l => l.missing.length)).toEqual([
    { id: 'lane-5', supportedMetres: 39, missing: [34] },
  ])
  for (const row of runs[0]!.trace) if (row[7] === 'mission') row[4] = 0
  expect(replayPx4Survey(runs).supportedMetres).toBe(192)
})

test('missing sorties, reserve failures, stale tracks and incomplete returns invalidate PX4 replay', async () => {
  const runs = await recordedFlights()
  expect(() => replayPx4Survey(runs.slice(1))).toThrow()
  expect(() => replayPx4Survey(runs.slice().reverse())).toThrow()
  for (const fault of ['reserve', 'timing', 'sequence', 'landing', 'return', 'frame', 'mode']) {
    const changed = structuredClone(runs)
    const leg = changed[0]!
    if (fault === 'reserve') leg.min = 29
    if (fault === 'timing') leg.cadence.cadence.heartbeat.maxGapMs = 1001
    if (fault === 'sequence') leg.reports.pop()
    if (fault === 'landing') leg.end.armed = true
    if (fault === 'return') leg.end.position.north = 5
    if (fault === 'frame') leg.trace[3]![0] = 2
    if (fault === 'mode') leg.trace[3]![7] = 'guided'
    expect(() => replayPx4Survey(changed)).toThrow()
  }
})

test('a missing east coordinate cannot fill the one metre PX4 gap on lane 5', async () => {
  const flights = await recordedFlights()
  const sample = flights[0]!.trace[2189]!
  expect(sample[0]).toBe(2189)
  expect(sample[2]).toBeGreaterThanOrEqual(14)
  expect(sample[2]).toBeLessThan(15)
  expect(sample[3]).toBeLessThan(-1)
  // The lane lies on east zero. Arithmetic on JSON null used to give 720/720.
  for (const east of [null, false, '0', [], [0], NaN, Infinity]) {
    Reflect.set(sample, 3, east)
    expect(() => replayPx4Survey(flights)).toThrow()
  }
})

test('PX4 replay requires typed timing, complete plan metadata and matching return evidence', async () => {
  const recorded = await recordedFlights()
  for (const fault of ['timing', 'freshness', 'gap', 'rate', 'duration', 'report-time', 'report-width', 'charge', 'home', 'last-frame', 'energy', 'blockers']) {
    const flights = structuredClone(recorded)
    const first = flights[0]!
    if (fault === 'timing') Reflect.set(first.trace[0]!, 1, null)
    if (fault === 'freshness') Reflect.set(first.cadence, 'withinFreshnessBudget', 'false')
    if (fault === 'gap') Reflect.set(first.cadence.cadence.heartbeat, 'maxGapMs', '1')
    if (fault === 'rate') first.cadence.cadence.localPosition.hz = null
    if (fault === 'duration') Reflect.set(first.cadence.cadence, 'elapsedMs', String(first.cadence.cadence.elapsedMs))
    if (fault === 'report-time') Reflect.set(first.reports[0]!, 0, false)
    if (fault === 'report-width') first.reports[0]!.push(0)
    if (fault === 'charge') Reflect.set(first.end, 'batteryPercent', '48')
    if (fault === 'home') Reflect.set(first.end.position, 'north', null)
    if (fault === 'last-frame') first.trace.at(-1)![2] = 22
    if (fault === 'energy') first.part.requiredWh = 999
    if (fault === 'blockers') Reflect.set(first.part.ownedSimulator, 'blockers', [])
    expect(() => replayPx4Survey(flights)).toThrow()
  }
})
