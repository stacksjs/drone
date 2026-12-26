import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { downloadVehicleFile, downloadVehicleLog, parameterValueProblem, readParameterCatalog, writeDescribedParameter } from '../resources/functions/drone/drivers'
import type { createPx4Driver, GeofenceRegion, MissionItem, RallyPoint } from '../resources/functions/drone/drivers'
import { normalizeMissionItem } from '../resources/functions/drone/drivers/mission-items'
import { correctionChecksum } from '../resources/functions/drone/drivers/corrections'
import { DriverProtocolError } from '../resources/functions/drone/drivers/protocol'

export interface ServiceReference {
  /** Folder the simulator treats as `/`. Its files are the reference for everything it sends. */
  root: string
  /** A parameter whose value is known, and the smallest believable table. */
  parameter: { id: string, value: number, atLeast: number }
  /** ArduPilot keeps the first item for home and drops waypoint details that PX4 keeps. */
  mission: { home: boolean, keepsWaypointDetails: boolean }
  /** A disarmed ArduCopter refuses to move. PX4 can accept the request and wait. */
  repositionRefused: boolean
  /** Whether the firmware stores a description of its own parameters. */
  describesParameters: boolean
  /** ArduPilot lets any client aim. PX4 obeys only the client that claimed control. */
  gimbal: 'open' | 'claimed'
  /** Simulated PX4 takes the computer's date and may not change it. ArduCopter is set up to wait for one. */
  startsWithDate: boolean
  /** Relays each message and reports what the autopilot itself put back together. */
  corrections: (messages: Uint8Array[], relay: (message: Uint8Array) => void) => Promise<unknown>
  /** Opens a second client on another port of the same vehicle. */
  otherClient: () => Promise<Pick<Awaited<ReturnType<typeof createPx4Driver>>, 'protocol' | 'close'>>
  /** Writes one log while disarmed. */
  record: () => Promise<void>
  logFolder: string
  logName: RegExp
  /** Prefix that reaches the log folder over file transfer. */
  logPrefix: string
}

const rejected = (error: unknown) => error instanceof DriverProtocolError && error.code === 'rejected'
const place = { latitudeDeg: 1.0001, longitudeDeg: 1 }

/**
 * Runs every bounded driver service against real firmware. Each check reports on its own, so one
 * surprise does not hide the rest. The vehicle has to stay disarmed throughout.
 */
export async function checkDriverServices(adapter: Pick<Awaited<ReturnType<typeof createPx4Driver>>, 'protocol' | 'read'>, reference: ServiceReference) {
  const p = adapter.protocol, { root } = reference, steps: Record<string, unknown> = {}, failures: string[] = []
  const step = async (name: string, check: () => Promise<unknown>) => {
    const started = performance.now()
    try { steps[name] = { result: await check(), elapsedMs: Math.round(performance.now() - started) } }
    catch (error) {
      failures.push(name)
      steps[name] = { failed: error instanceof Error ? error.message : String(error) }
      console.error('SITL service failed', name, error)
    }
    assert.equal(adapter.read()?.armed, false)
  }
  await step('interval', async () => {
    const interval = await p.readMessageInterval(32)
    assert.equal(interval.intervalUs, 200000)
    return interval
  })
  await step('clock', async () => {
    const clock = await p.measureClockOffset()
    assert(clock.uncertaintyMs < 250)
    return clock
  })
  await step('parameters', async () => {
    const list = await p.listParameters(), known = list.find(item => item.id === reference.parameter.id)
    assert(list.length >= reference.parameter.atLeast && new Set(list.map(item => item.id)).size === list.length)
    assert.equal(known?.value, reference.parameter.value)
    return { count: list.length }
  })
  await step('parameter descriptions', async () => {
    if (!reference.describesParameters) { await assert.rejects(readParameterCatalog(p), rejected); return 'not offered' }
    const catalog = await readParameterCatalog(p), live = await p.listParameters(), { id, value } = reference.parameter
    // The description comes from the same build, so it has to cover every live parameter with its type.
    assert.deepEqual(live.filter(item => catalog.parameters.get(item.id)?.type !== item.type).map(item => item.id), [])
    const outside = live.filter(item => { const known = catalog.parameters.get(item.id)!; return !known.readOnly && parameterValueProblem(known, item.value) !== null }).map(item => item.id)
    const bounded = live.find(item => { const known = catalog.parameters.get(item.id)!; return known.type === 6 && known.maximum !== null && !known.readOnly && !known.bits.length })
    assert(bounded, 'No bounded parameter to refuse')
    await assert.rejects(writeDescribedParameter(p, catalog, bounded.id, catalog.parameters.get(bounded.id)!.maximum! + 1), /cannot be above/)
    assert.equal((await p.readParameter(bounded.id)).value, bounded.value)
    try { assert.equal((await writeDescribedParameter(p, catalog, id, value + 1)).parameter.value, value + 1) }
    finally { await writeDescribedParameter(p, catalog, id, value) }
    assert.equal((await p.readParameter(id)).value, value)
    return { path: catalog.path, described: catalog.parameters.size, live: live.length, refused: bounded.id, liveOutsideDescription: outside }
  })
  await step('home', async () => {
    const home = await p.setHome({ latitudeDeg: 1.00002, longitudeDeg: 1.00001, altitudeM: 11 })
    assert.deepEqual(await p.readHome(), { latitudeDeg: home.latitudeDeg, longitudeDeg: home.longitudeDeg, altitudeM: home.altitudeM })
    return home
  })
  await step('reposition', async () => {
    const request = p.sendLocationCommand({ action: 'reposition', ...place, altitudeM: 20, altitudeReference: 'msl' })
    if (reference.repositionRefused) { await assert.rejects(request, rejected); return 'rejected' }
    return request.then(ack => ack, error => { assert(rejected(error)); return 'rejected' })
  })
  await step('vehicle state', async () => {
    const unavailable = (error: unknown) => error instanceof DriverProtocolError && error.code === 'unavailable'
    assert.equal(await p.readLandedState(), 'on-ground')
    const held = await p.setMode('hold'), returning = await p.setMode('return'), again = await p.setMode('hold')
    assert.deepEqual([returning.mode, again.mode], ['rtl', held.mode])
    const disarmed = await p.disarm()
    // None of these may reach the vehicle: no plan yet, not armed, and a forced or misplaced raw command.
    await assert.rejects(p.setMode('mission'), unavailable)
    await assert.rejects(p.takeOff(10), unavailable)
    await assert.rejects(p.setMode('takeoff'), unavailable)
    await assert.rejects(p.sendCommand(400, [1, 21196]), unavailable)
    if (!reference.mission.home) await assert.rejects(p.sendCommand(22, [0, 0, 0, 0, 0, 0, 12]), unavailable)
    return { held, returning, disarmed }
  })
  if (reference.gimbal === 'open') await step('gimbal', async () => {
    const settle = async (pitchDeg: number, yawDeg: number, toleranceDeg: number) => {
      const deadline = performance.now() + 5000
      for (;;) {
        const seen = await p.readGimbal()
        if (seen.yawReference === 'vehicle' && Math.abs(seen.pitchDeg - pitchDeg) < toleranceDeg && Math.abs(seen.yawDeg - yawDeg) < toleranceDeg) return seen
        assert(performance.now() < deadline, `Gimbal did not reach ${pitchDeg}, ${yawDeg}: ${JSON.stringify(seen)}`)
        await Bun.sleep(100)
      }
    }
    await p.pointGimbal({ pitchDeg: -30, yawDeg: 45, yawReference: 'vehicle' })
    const angles = await settle(-30, 45, 1)
    // The vehicle faces north, so an absolute direction reads almost the same.
    await p.pointGimbal({ pitchDeg: -60, yawDeg: -90, yawReference: 'north' })
    const north = await settle(-60, -90, 3)
    // A point 100 m north, 100 m west and 60 m below. Its direction follows from the geometry alone.
    const at = adapter.read()!.position, metersPerDegree = 6378137 * Math.PI / 180
    await p.sendLocationCommand({ action: 'point-at', latitudeDeg: 1 + 100 / metersPerDegree, longitudeDeg: 1 - 100 / (metersPerDegree * Math.cos(Math.PI / 180)), altitudeM: -50, altitudeReference: 'msl' })
    const pitchDeg = -Math.atan2(60 + -at.down, Math.hypot(100 - at.north, 100 + at.east)) * 180 / Math.PI, yawDeg = Math.atan2(-100 - at.east, 100 - at.north) * 180 / Math.PI
    const place = await settle(pitchDeg, yawDeg, 3)
    await p.sendCommand(197)
    return { angles, north, place, expected: { pitchDeg, yawDeg } }
  })
  else await step('gimbal', async () => {
    const settle = async (yaw: 'yawDeg' | 'northYawDeg', pitchDeg: number, yawDeg: number, toleranceDeg: number) => {
      const deadline = performance.now() + 5000
      for (;;) {
        const seen = await p.readGimbalOutput()
        if (Math.abs(seen.pitchDeg - pitchDeg) < toleranceDeg && Math.abs((seen[yaw] ?? NaN) - yawDeg) < toleranceDeg) return seen
        assert(performance.now() < deadline, `Gimbal output did not reach ${pitchDeg}, ${yawDeg}: ${JSON.stringify(seen)}`)
        await Bun.sleep(100)
      }
    }
    const aim = (pitchDeg: number, yawDeg: number, yawReference: 'vehicle' | 'north' = 'vehicle') => p.pointGimbal({ pitchDeg, yawDeg, yawReference })
    assert.deepEqual(await p.readGimbalControl(), { holder: null, held: false })
    await assert.rejects(aim(-30, 45), rejected)
    const claimed = await p.claimGimbal()
    await aim(-30, 45)
    const angles = await settle('yawDeg', -30, 45, 1)
    // The default lower limit is 45 degrees. PX4 accepts more, repeats the request and stops at the limit.
    await aim(-60, 0)
    const limited = await settle('yawDeg', -45, 0, 1), reported = await p.readGimbal()
    assert(Math.abs(reported.pitchDeg + 60) < 1, JSON.stringify(reported))
    await aim(-20, -90, 'north')
    const north = await settle('northYawDeg', -20, -90, 3)
    // Another client takes control, as PX4 allows. Nothing here takes it back without being told to.
    const other = { systemId: 255, componentId: 190 }
    await p.sendCommand(1001, [other.systemId, other.componentId, -1, -1])
    // PX4 repeats its report about every 10 ms, so the change can take a moment to show.
    const shown = performance.now() + 2000
    while ((await p.readGimbalControl()).holder?.systemId !== other.systemId) { assert(performance.now() < shown, 'PX4 never reported the other client'); await Bun.sleep(20) }
    assert.deepEqual((await p.readGimbalControl()).holder, other)
    await assert.rejects(aim(0, 0), rejected)
    await assert.rejects(p.claimGimbal(), rejected)
    assert.deepEqual((await p.releaseGimbal()).holder, other)
    await p.claimGimbal({ takeOver: true })
    // A point 100 m north, 100 m west and 60 m below. Its direction follows from the geometry alone.
    const at = adapter.read()!.position, metersPerDegree = 6378137 * Math.PI / 180
    await p.sendLocationCommand({ action: 'point-at', latitudeDeg: 1 + 100 / metersPerDegree, longitudeDeg: 1 - 100 / (metersPerDegree * Math.cos(Math.PI / 180)), altitudeM: -50, altitudeReference: 'msl' })
    const pitchDeg = -Math.atan2(60 + -at.down, Math.hypot(100 - at.north, 100 + at.east)) * 180 / Math.PI, yawDeg = Math.atan2(-100 - at.east, 100 - at.north) * 180 / Math.PI
    const place = await settle('northYawDeg', pitchDeg, yawDeg, 3)
    await p.sendCommand(197)
    const neutral = await settle('yawDeg', 0, 0, 1), released = await p.releaseGimbal()
    assert.equal(released.holder, null)
    await assert.rejects(aim(-30, 45), rejected)
    return { claimed, angles, limited: { output: limited, reported }, north, place, expected: { pitchDeg, yawDeg }, neutral, released }
  })
  await step('date', async () => {
    const near = (seen: number | null, expected: number) => assert(seen !== null && Math.abs(seen - expected) < 2000, `Vehicle date ${seen}`)
    const day = 86_400_000, first = await p.readDate()
    if (reference.startsWithDate) {
      near(first.unixMs, Date.now())
      assert.equal((await p.setDate(Date.now())).changed, false)
      await assert.rejects(p.setDate(Date.now() + day), rejected)
    }
    else {
      assert.deepEqual(first, { unixMs: null })
      assert.equal((await p.setDate(Date.now())).changed, true)
      assert.equal((await p.setDate(Date.now())).changed, false)
    }
    await assert.rejects(p.setDate(Date.now() - day), rejected)
    near((await p.readDate()).unixMs, Date.now())
    return { startedWithDate: first.unixMs !== null, set: reference.startsWithDate ? 'kept its own, as reported' : 'confirmed', back: 'refused' }
  })
  await step('corrections', async () => {
    // Synthetic messages with a real checksum: one packet, two, an exact multiple that needs an empty end, and the longest.
    const messages = [100, 200, 360, 720].map(size => {
      const bytes = Uint8Array.from({ length: size }, (_, i) => i * 7 & 0x7F)
      bytes.set([0xD3, size - 6 >> 8, size - 6 & 255, 4000 >> 4, 0])
      const crc = correctionChecksum(bytes.subarray(0, -3))
      bytes.set([crc >> 16, crc >> 8 & 255, crc & 255], size - 3)
      return bytes
    })
    return reference.corrections(messages, message => { p.relayCorrection(message, performance.now()) })
  })
  await step('mission', async () => {
    const { home, keepsWaypointDetails } = reference.mission, arduPilotItems = home
    const details = keepsWaypointDetails ? { acceptanceRadiusM: 3, yawDeg: 90 } : { acceptanceRadiusM: 0, yawDeg: 0 }
    const items: MissionItem[] = [
      ...home ? [{ command: 16, frame: 5, latitudeDeg: 1, longitudeDeg: 1, altitudeM: 10 } as const] : [],
      { command: 22, frame: 6, ...place, altitudeM: 12 }, { command: 178, speedMps: 2.5 },
      { command: 16, frame: 6, latitudeDeg: 1.0002, longitudeDeg: 1, altitudeM: 12, ...details },
      { command: 19, frame: 6, latitudeDeg: 1.0002, longitudeDeg: 1.0001, altitudeM: 12, holdSeconds: 15 },
      { command: 93, delaySeconds: 5 },
      { command: 195, frame: 6, latitudeDeg: 1.0002, longitudeDeg: 1.0002, altitudeM: 1 }, { command: 206, distanceM: 7.5, photoAtStart: true },
      { command: 177, toIndex: home ? 3 : 2, repeats: 2 }, { command: 206, distanceM: 0 }, { command: 197 },
      { command: 2000, photos: 1, sequence: 1 }, { command: 2000, photos: 5, intervalSeconds: 2 },
      ...arduPilotItems ? [
        { command: 18, frame: 6, ...place, altitudeM: 12, turns: 2, radiusM: 20, direction: 'counterclockwise' } as const,
        { command: 16, frame: 11, ...place, altitudeM: 25, ...details } as const,
      ] : [],
      { command: 21, frame: 6, ...place, altitudeM: 0 }, { command: 20 },
    ]
    // Only storage is checked here. ArduCopter 4.7 would fly these turns the other way, so the driver has to be told.
    if (arduPilotItems) await assert.rejects(p.uploadMission(items), /fly the turns clockwise/)
    await p.uploadMission(items, { allowWrongTurns: true })
    const stored = await p.downloadMission(), from = home ? 1 : 0
    assert.equal(stored.length, items.length)
    assert.deepEqual(stored.slice(from), items.slice(from).map(normalizeMissionItem))
    return { commands: stored.map(item => item.command) }
  })
  await step('edited plan', async () => {
    const { home, keepsWaypointDetails } = reference.mission
    const plan: MissionItem[] = [
      { command: 16, frame: home ? 5 : 6, ...place, altitudeM: 10 }, { command: 16, frame: 6, latitudeDeg: 1.0003, longitudeDeg: 1, altitudeM: 12.345, holdSeconds: 2, yawDeg: 270 },
      { command: 206, distanceM: 5 }, { command: 20 },
    ]
    await p.uploadMission(plan)
    const kept = await p.checkPlan()
    assert(kept.changed !== true && kept.checkedAtMs !== undefined && (kept.id !== null) === keepsWaypointDetails)
    const other = await reference.otherClient()
    try {
      await other.protocol.uploadMission(plan.with(1, { command: 16, frame: 6, latitudeDeg: 1.0003, longitudeDeg: 1, altitudeM: 14 }))
    }
    finally { other.close() }
    const edited = await p.checkPlan()
    assert.equal(edited.changed, true)
    await assert.rejects(p.resumeMission(1), (error: unknown) => error instanceof DriverProtocolError && error.code === 'unavailable')
    return { kept, edited }
  })
  await step('fence', async () => {
    const regions: GeofenceRegion[] = [
      { kind: 'polygon', rule: 'stay-inside', vertices: [{ latitudeDeg: 0.999, longitudeDeg: 0.999 }, { latitudeDeg: 0.999, longitudeDeg: 1.001 }, { latitudeDeg: 1.001, longitudeDeg: 1.001 }, { latitudeDeg: 1.001, longitudeDeg: 0.999 }] },
      { kind: 'circle', rule: 'stay-outside', center: { latitudeDeg: 1.0005, longitudeDeg: 1.0005 }, radiusM: 12.5 },
    ]
    await p.uploadFence(regions)
    assert.deepEqual(await p.downloadFence(), regions)
    await p.uploadFence([])
    assert.deepEqual(await p.downloadFence(), [])
    return { regions: regions.length, cleared: true }
  })
  await step('rally', async () => {
    const points: RallyPoint[] = [{ frame: 6, ...place, altitudeM: 30 }]
    await p.uploadRally(points)
    assert.deepEqual(await p.downloadRally(), points)
    await p.uploadRally([])
    assert.deepEqual(await p.downloadRally(), [])
    return { points: points.length, cleared: true }
  })
  await step('files', async () => {
    // ArduPilot's simulator leaves files directly in `/` out of its listing, so this uses folders.
    const names = Array.from({ length: 30 }, (_, i) => `sample-${String(i).padStart(2, '0')}.bin`)
    const original = Buffer.from(Uint8Array.from({ length: 70_000 }, (_, i) => i * 13 + (i >> 7))), copied: Uint8Array[] = []
    mkdirSync(join(root, 'bench/older'), { recursive: true })
    names.forEach((name, i) => writeFileSync(join(root, 'bench', name), i ? original.subarray(0, i) : original))
    assert((await p.listFiles('/')).some(item => item.name === 'bench' && item.kind === 'directory'))
    const listed = (await p.listFiles('/bench')).filter(item => !item.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name))
    assert.deepEqual(listed, [{ name: 'older', kind: 'directory', sizeBytes: null }, ...names.map((name, i) => ({ name, kind: 'file', sizeBytes: i || original.length }))])
    const copy = await downloadVehicleFile(p, `/bench/${names[0]}`, bytes => { copied.push(bytes) })
    assert(copy.verified && Buffer.concat(copied).equals(original))
    await assert.rejects(p.readFile('/bench/missing.bin', 0, 10), rejected)
    return { listed: listed.length, copy }
  })
  await step('logs', async () => {
    const folder = join(root, reference.logFolder)
    const files = () => (readdirSync(folder, { recursive: true }) as string[]).filter(name => reference.logName.test(name)).sort()
    await reference.record()
    let last = '', stableSince = performance.now()
    const deadline = stableSince + 20_000
    while (performance.now() - stableSince < 2000) {
      const sizes = JSON.stringify(files().map(name => [name, statSync(join(folder, name)).size]))
      if (sizes !== last || sizes === '[]') { last = sizes; stableSince = performance.now() }
      assert(performance.now() < deadline, 'Simulated log never settled')
      await Bun.sleep(100)
    }
    const logs = await p.listLogs(), log = logs.at(-1)!, name = files().at(-1)!, original = readFileSync(join(folder, name))
    assert(logs.length === files().length && log.sizeBytes > 1000 && log.sizeBytes <= original.length)
    const copied: Uint8Array[] = [], copy = await downloadVehicleLog(p, log, bytes => { copied.push(bytes) })
    assert(Buffer.concat(copied).equals(original.subarray(0, log.sizeBytes)))
    const byFile: Uint8Array[] = [], fileCopy = await downloadVehicleFile(p, `${reference.logPrefix}/${name}`, bytes => { byFile.push(bytes) })
    assert(fileCopy.verified && Buffer.concat(byFile).equals(original.subarray(0, fileCopy.sizeBytes)))
    return { logs: logs.length, copy, fileCopy }
  })
  return { steps, failures }
}
