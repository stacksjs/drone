import assert from 'node:assert/strict'
import type { createPx4Driver, MissionItem } from '../resources/functions/drone/drivers'
import type { AutopilotDriverId } from '../resources/functions/drone/drivers/profiles'
import type { AutopilotProtocol } from '../resources/functions/drone/drivers/protocol'
import { describeVehicleEvent, readEventCatalog } from '../resources/functions/drone/drivers/event-descriptions'
import { DriverProtocolError } from '../resources/functions/drone/drivers/protocol'
import { px4EventId } from '../resources/functions/drone/drivers/vehicle-events'
import { defaultLimits } from '../resources/functions/drone/safety'

const metersPerDegree = 6378137 * Math.PI / 180, altitudeM = 12
export const at = (north: number, east: number) => ({ latitudeDeg: 1 + north / metersPerDegree, longitudeDeg: 1 + east / (metersPerDegree * Math.cos(Math.PI / 180)) })
interface FlightProfile {
  /** ArduPilot stores home as item 0. */
  home: boolean
  /** ArduPilot does not keep an acceptance radius. PX4 uses a wide default without one. */
  acceptanceRadiusM?: number
  requestProgress: boolean
  /** PX4's simulated vehicle wanders by about a metre in Hold. ArduCopter's stays within centimetres. */
  toleranceM: number
  start: (p: AutopilotProtocol) => Promise<unknown>
  pause: (p: AutopilotProtocol) => Promise<unknown>
  /** What the firmware reports once the landed vehicle has disarmed itself. */
  afterDisarm: (progress: { currentIndex: number, state: string }) => boolean
}
export const flightProfiles = {
  ardupilot: {
    home: true, requestProgress: true, toleranceM: 1,
    // Landed Auto starts with an explicit mission start. Guided allows arming first.
    async start(p) { await p.setMode('guided'); await p.arm(); await p.sendCommand(300) },
    pause: p => p.sendCommand(193, [0]),
    // ArduCopter does not report completion here. It selects item 1 again and keeps saying `active`.
    afterDisarm: progress => progress.currentIndex === 1 && progress.state === 'active',
  },
  px4: {
    home: false, acceptanceRadiusM: 1, requestProgress: false, toleranceM: 3,
    async start(p) { await p.arm(); await p.setMode('mission') },
    pause: p => p.setMode('hold'),
    afterDisarm: progress => progress.state === 'complete',
  },
} satisfies Record<string, FlightProfile>

/** Metres north and east of home, in flight order. The leg to `far` is interrupted. */
type Place = readonly [north: number, east: number]
type Truth = () => Promise<{ north: number, east: number }>
const distance = (from: { north: number, east: number }, to: Place) => Math.hypot(from.north - to[0], from.east - to[1])
const places: Record<'first' | 'hold' | 'far' | 'back', Place> = { first: [20, 0], hold: [20, 10], far: [0, 24], back: [0, 0] }
function plan(profile: FlightProfile) {
  const waypoint = (name: keyof typeof places) => ({ command: 16, frame: 6, ...at(...places[name]), altitudeM, ...profile.acceptanceRadiusM ? { acceptanceRadiusM: profile.acceptanceRadiusM } : {} } as const)
  const items: MissionItem[] = profile.home ? [{ command: 16, frame: 5, latitudeDeg: 1, longitudeDeg: 1, altitudeM: 10 }] : []
  const base = items.length
  items.push(
    { command: 22, frame: 6, ...at(0, 0), altitudeM }, { command: 178, speedMps: 2 }, waypoint('first'),
    // PX4 starts a command 19 hold within NAV_ACC_RAD, 10 m by default. A waypoint has its own radius.
    profile.home ? { command: 19, frame: 6, ...at(...places.hold), altitudeM, holdSeconds: 4 } : { ...waypoint('hold'), holdSeconds: 4 }, { command: 93, delaySeconds: 3 },
    // Fly to the first two places once more.
    { command: 177, toIndex: base + 2, repeats: 1 },
    waypoint('far'), waypoint('back'), { command: 21, frame: 6, ...at(0, 0), altitudeM: 0 },
  )
  const stops: Record<number, Place> = { [base + 2]: places.first, [base + 3]: places.hold, [base + 6]: places.far, [base + 7]: places.back }
  return { items, stops, interrupted: base + 6, last: items.length - 1, flown: [2, 3, 2, 3, 6, 7].map(step => base + step) }
}

/** Flies the uploaded plan in the isolated simulator, interrupts one leg and lets the plan finish. */
export async function flyUploadedMission(adapter: Pick<Awaited<ReturnType<typeof createPx4Driver>>, 'protocol' | 'read'>, driver: AutopilotDriverId, truth?: Truth) {
  const profile: FlightProfile = flightProfiles[driver], { items, stops, interrupted, last, flown } = plan(profile), travelItems = Object.keys(stops).map(Number)
  const p = adapter.protocol, started = performance.now(), nearest: Record<number, number> = {}, order: number[] = [], modes: string[] = []
  let maxSpeedMps = 0, maxAltitudeM = 0, travelling = false, landed = false
  const observe = () => {
    const t = adapter.read()
    assert(t && t.positionHealthy && !p.faulted && t.batteryPercent >= 30, 'Lost simulated telemetry or battery reserve')
    const ageMs = performance.now() - t.receivedAtMs, { north, east, down } = t.position
    assert(ageMs >= 0 && ageMs <= defaultLimits.maxTelemetryAgeMs, `Stale telemetry at ${ageMs} ms`)
    assert(Math.hypot(north, east) < 32 && -down < 15, 'Outside the planned area')
    if (modes.at(-1) !== t.mode) modes.push(t.mode)
    const progress = p.snapshot().missionProgress
    // ArduCopter rewinds the plan when it disarms. That report can arrive before the disarmed heartbeat.
    landed ||= travelling && (!t.armed || (order.at(-1) === last && progress !== null && progress.currentIndex < last))
    if (progress && !landed) {
      if (order.at(-1) !== progress.currentIndex) { order.push(progress.currentIndex); console.error('SITL mission item', progress.currentIndex, progress.state) }
      travelling ||= progress.currentIndex >= travelItems[0]!
      const stop = stops[progress.currentIndex]
      if (stop) nearest[progress.currentIndex] = Math.min(nearest[progress.currentIndex] ?? Infinity, distance(t.position, stop))
    }
    const speed = Math.hypot(t.velocity.north, t.velocity.east)
    if (travelling) maxSpeedMps = Math.max(maxSpeedMps, speed)
    maxAltitudeM = Math.max(maxAltitudeM, -down)
    return { ...t, progress, speed }
  }
  const until = async (check: (sample: ReturnType<typeof observe>) => boolean, timeoutMs: number, reason: string) => {
    const deadline = performance.now() + timeoutMs
    for (;;) {
      const sample = observe()
      if (check(sample)) return sample
      assert(performance.now() < deadline, `${reason}: ${JSON.stringify(sample)}`)
      await Bun.sleep(50)
    }
  }
  assert.deepEqual(await p.uploadMission(items), { count: items.length, accepted: true })
  if (profile.requestProgress) await p.setMessageRate(42, 5)
  // The first report can still describe the plan the vehicle held before.
  const waiting = await until(s => s.progress?.state === 'not-started', 3000, 'The transferred mission was not reported')
  assert(!waiting.armed)
  assert.deepEqual([waiting.progress!.itemCount, waiting.progress!.state], [items.length - (profile.home ? 1 : 0), 'not-started'])
  await profile.start(p)
  await until(s => s.armed && s.mode === 'mission' && s.progress?.state === 'active', 3000, 'Mission did not start')

  await until(s => s.progress?.currentIndex === interrupted && distance(s.position, places.hold) > 3, 150_000, 'Interrupted leg not reached')
  await profile.pause(p)
  await until(s => profile.toleranceM > 1 || s.speed < 0.15, 8000, 'Mission did not pause')
  if (profile.toleranceM > 1) for (let i = 0; i < 80; i++) { observe(); await Bun.sleep(50) }
  const stopped = observe(), truthBefore = await truth?.(), heldFrom = performance.now()
  let maxDriftM = 0
  // At 2 m/s an unpaused plan would cover about 20 m in this time.
  while (performance.now() - heldFrom < 10_000) {
    const s = observe()
    assert.equal(s.progress?.currentIndex, interrupted)
    maxDriftM = Math.max(maxDriftM, distance(s.position, [stopped.position.north, stopped.position.east]))
    await Bun.sleep(50)
  }
  assert(maxDriftM < profile.toleranceM, `Paused vehicle moved ${maxDriftM} m`)
  const truthAfter = await truth?.(), trueDriftM = truthBefore && truthAfter ? Math.hypot(truthAfter.north - truthBefore.north, truthAfter.east - truthBefore.east) : null
  const remainingM = distance(stopped.position, places.far)
  assert(remainingM > 5, 'Paused too close to its waypoint to prove anything')
  const reportedWhilePaused = observe().progress!.state
  assert.equal(reportedWhilePaused, 'paused')
  // The driver has to refuse this itself, before the firmware gets to decide.
  assert.equal(await p.readLandedState(), 'in-air')
  await assert.rejects(p.disarm(), (error: unknown) => error instanceof DriverProtocolError && error.code === 'unavailable')
  const resumed = await p.resumeMission(interrupted)
  await until(s => distance(s.position, [stopped.position.north, stopped.position.east]) > 4 && s.progress?.state === 'active', 10_000, 'Mission did not move again')
  await until(s => s.progress?.currentIndex === interrupted + 1, 60_000, 'Interrupted leg was not finished')
  const returnFrom = performance.now()
  await until(s => s.progress?.currentIndex === last, 60_000, 'Return leg was not finished')
  // 24 m takes 12 s at the uploaded 2 m/s, and more than 10 s only below 2.4 m/s.
  const returnLegS = (performance.now() - returnFrom) / 1000
  assert(returnLegS > 10, `Speed change ignored: ${returnLegS} s`)

  const down = await until(s => !s.armed, 120_000, 'Mission did not land and disarm')
  assert(distance(down.position, places.back) < profile.toleranceM && Math.abs(down.position.down) < profile.toleranceM, JSON.stringify(down.position))
  const trueLanding = await truth?.() ?? null
  assert.equal(order.at(-1), last, 'Disarmed before the landing item')
  const ended = await until(s => s.progress !== null && profile.afterDisarm(s.progress), 3000, 'Unexpected report after disarming')
  assert.equal(ended.armed, false)
  for (const index of travelItems) assert(nearest[index]! < 2.5, `Item ${index} missed by ${nearest[index]} m`)
  assert.deepEqual(order.filter(index => travelItems.includes(index)), flown, `Items flown out of order: ${order}`)
  // Both firmwares narrate a flight. Their wording is recorded and never used to decide anything.
  const messages = p.messages().map(({ severity, text, complete, count }) => ({ severity, text, complete, count }))
  assert(messages.length > 0, 'The firmware said nothing during a whole flight')
  assert(messages.every(message => /^[\x20-\x7E]+$/.test(message.text)), `Unreadable vehicle message: ${JSON.stringify(messages)}`)
  assert(messages.every(message => message.complete), `Incomplete vehicle message: ${JSON.stringify(messages)}`)
  // PX4 also numbers its events, so a whole flight shows whether any went missing.
  const events = p.events(), eventCounts = p.eventCounts(), sentences: string[] = []
  if (driver === 'px4') {
    for (const name of ['commander_armed_by', 'commander_takeoff_detected', 'commander_landing_detected', 'commander_disarmed_by']) assert(events.some(event => event.id === px4EventId(name)), `No ${name} event`)
    assert.equal(eventCounts.lost, 0)
    const catalog = await readEventCatalog(p)
    for (const event of events.filter(event => event.severity !== 'protocol')) {
      const described = describeVehicleEvent(catalog, event)
      assert(described, `Event ${event.id} is missing from the vehicle's own file`)
      sentences.push(described.message)
    }
    // PX4 also says these as plain text, which checks the wording and its packed argument independently.
    for (const name of ['commander_armed_by', 'commander_disarmed_by']) {
      const sentence = describeVehicleEvent(catalog, events.find(event => event.id === px4EventId(name))!)!.message
      assert(messages.some(message => message.text === sentence), `${name} reads "${sentence}", unlike the vehicle's own text`)
    }
  }
  return {
    eventCounts, sentences, eventIds: events.filter(event => event.severity !== 'protocol').map(event => event.id), messages, items: items.length, order, modes, nearestM: nearest, returnLegS, maxReportedSpeedMps: maxSpeedMps, maxAltitudeM, elapsedMs: Math.round(performance.now() - started),
    pause: { item: interrupted, maxDriftM, trueDriftM, remainingM, reportedWhilePaused, resumed }, landed: down.position, trueLanding, afterDisarm: ended.progress, minimumReservePercent: 30,
  }
}
