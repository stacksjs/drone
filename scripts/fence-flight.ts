import assert from 'node:assert/strict'
import type { createPx4Driver, GeofenceRegion, MissionItem, RallyPoint } from '../resources/functions/drone/drivers'
import type { AutopilotDriverId } from '../resources/functions/drone/drivers/profiles'
import { DriverProtocolError } from '../resources/functions/drone/drivers/protocol'
import { checkHeightLimit } from '../resources/functions/drone/drivers/height-limit'
import { checkRouteAgainstFence } from '../resources/functions/drone/drivers/route-fence'
import { defaultLimits } from '../resources/functions/drone/safety'
import { at, flightProfiles } from './uploaded-mission-flight'

type Place = readonly [north: number, east: number]
type Reaction = 'report' | 'return'
type Position = { north: number, east: number, down: number }
type Adapter = Pick<Awaited<ReturnType<typeof createPx4Driver>>, 'protocol' | 'read'>
type Truth = () => Promise<{ north: number, east: number }>
/**
 * Each shape is flown twice across its forbidden ground, and only the response differs between those two flights.
 * `clear` loads the circle and the notch, set to return, and reaches the same places by a detour around them.
 * The `height` flights load no shape. They set a height limit that the same plan climbs through.
 * The `area` flights load a circle to stay inside, with one place of the plan outside it, and a closed circle off the route.
 * The `overlap` flight loads two circles to stay inside. Every place is inside one of them, and home is outside the second.
 */
export const fenceFlights = ['report', 'return', 'notch-report', 'notch-return', 'block-report', 'block-return', 'clear', 'height-report', 'height-return', 'area-report', 'area-return', 'overlap'] as const
export type FenceFlight = typeof fenceFlights[number]

const altitudeM = 12, radiusM = 6
/**
 * Metres north and east of home. The leg from home to `far` crosses forbidden ground from 14 m to 26 m out.
 * Both firmwares check the places in a plan and not the path between them, so they accept it.
 * PX4 only uses a rally point more than 10 m from home and at least 2 m closer than home.
 */
const home: Place = [0, 0], closed: Place = [20, 0], far: Place = [30, 0], rally: Place = [14, -12]
/** A stay-inside area with a notch cut in from the east. Every place in the plan and the rally point are inside it. */
const corners: Place[] = [[-8, -18], [38, -18], [38, 20], [26, 20], [26, -6], [14, -6], [14, 20], [-8, 20]]
/** A closed area with corners, over the same stretch as the notch and the circle. */
const blockCorners: Place[] = [[14, -6], [26, -6], [26, 6], [14, 6]]
/** The way around the circle and the notch, through the 12 m between the notch and the edge of the area. */
const detour: Place[] = [[2, -12], [30, -12]]
/** The detour is planned to keep 4 m from every edge. The check has to accept it with a margin of 3 m. */
const plannedGapM = 4, marginM = 3
/** The far place is 3 m above the limit and every other place is 3 m below it. */
const limitM = 15, tallM = 18, raisedLimitM = 25, heightMarginM = 1
/** The circle to stay inside holds home and the rally point, and its edge crosses the leg to `far` 18.6 m out. */
const areaCenter: Place = [6, -6], areaM = 14, widerAreaM = 40
const areaRegions = (radius: number): GeofenceRegion[] => [
  { kind: 'circle', rule: 'stay-inside', center: at(...areaCenter), radiusM: radius },
  { kind: 'circle', rule: 'stay-outside', center: at(10, 12), radiusM: 3 },
]
/** The second circle starts before the first one ends, so the route from home to `far` never leaves both. */
const secondCenter: Place = [26, 0]
const distance = (from: { north: number, east: number }, to: Place) => Math.hypot(from.north - to[0], from.east - to[1])

/**
 * Three fences that forbid the same stretch of the leg. `insideM` is how far a position is past the nearest edge,
 * and at most 6 m on the planned line for each.
 */
const shapes: Record<'circle' | 'notch' | 'block', { region: GeofenceRegion, insideM: (position: { north: number, east: number }) => number }> = {
  circle: {
    region: { kind: 'circle', rule: 'stay-outside', center: at(...closed), radiusM },
    insideM: position => radiusM - distance(position, closed),
  },
  notch: {
    region: { kind: 'polygon', rule: 'stay-inside', vertices: corners.map(place => at(...place)) },
    insideM: ({ north, east }) => Math.min(north - 14, 26 - north, east + 6),
  },
  block: {
    region: { kind: 'polygon', rule: 'stay-outside', vertices: blockCorners.map(place => at(...place)) },
    insideM: ({ north, east }) => Math.min(north - 14, 26 - north, 6 - Math.abs(east)),
  },
}

/** `action` is the only setting that differs between the two flights. */
const settings: Record<AutopilotDriverId, { shared: Record<string, number>, action: string, values: Record<Reaction, number> }> = {
  ardupilot: { shared: { FENCE_ENABLE: 1 }, action: 'FENCE_ACTION', values: { report: 0, return: 1 } },
  // PX4 returns at 60 m and waits at 30 m by default, which is far above this small area.
  px4: { shared: { RTL_RETURN_ALT: 15, RTL_DESCEND_ALT: 10 }, action: 'GF_ACTION', values: { report: 1, return: 3 } },
}

async function write(p: Adapter['protocol'], id: string, value: number) {
  const current = await p.readParameter(id), written = await p.writeParameter(id, value, current.type)
  assert.equal(written.value, value)
  return { id, before: current.value, value }
}
/** PX4's navigator picks up changed settings at most once a second, and checks a new plan with the ones it has. */
const settingsTaken = async (driver: AutopilotDriverId) => { if (driver === 'px4') await Bun.sleep(1500) }
const waypoint = (driver: AutopilotDriverId, place: Place, heightM = altitudeM) => ({ command: 16, frame: 6, ...at(...place), altitudeM: heightM, ...driver === 'px4' ? { acceptanceRadiusM: 1 } : {} } as const)
/** Takes off, visits the places and lands at home. */
const planOf = (driver: AutopilotDriverId, places: MissionItem[]): MissionItem[] => [
  ...flightProfiles[driver].home ? [{ command: 16, frame: 5, latitudeDeg: 1, longitudeDeg: 1, altitudeM: 10 } as const] : [],
  { command: 22, frame: 6, ...at(...home), altitudeM }, { command: 178, speedMps: 2 },
  ...places, { command: 21, frame: 6, ...at(...home), altitudeM: 0 },
]

/** Starts the stored plan and records the flight until the vehicle has landed and disarmed itself. */
async function followMission(adapter: Adapter, driver: AutopilotDriverId, pastLimitM: (position: Position) => number, ceilingM: number, truth?: Truth) {
  const p = adapter.protocol, profile = flightProfiles[driver]
  const modes: string[] = []
  let deepestM = -Infinity, closestToFarM = Infinity, maxAltitudeM = 0
  let left: { mode: string, north: number, east: number, pastLimitM: number } | null = null, flying = false
  const observe = () => {
    const t = adapter.read()
    assert(t && t.positionHealthy && !p.faulted && t.batteryPercent >= 30, 'Lost simulated telemetry or battery reserve')
    const ageMs = performance.now() - t.receivedAtMs, { north, east, down } = t.position
    assert(ageMs >= 0 && ageMs <= defaultLimits.maxTelemetryAgeMs, `Stale telemetry at ${ageMs} ms`)
    assert(Math.hypot(north, east) < 36 && -down < ceilingM, 'Outside the planned area')
    if (modes.at(-1) !== t.mode) { modes.push(t.mode); console.error('SITL mode', t.mode, north.toFixed(1), east.toFixed(1)) }
    if (t.armed) {
      flying ||= t.mode === 'mission'
      if (flying && t.mode !== 'mission') left ??= { mode: t.mode, north, east, pastLimitM: pastLimitM(t.position) }
      deepestM = Math.max(deepestM, pastLimitM(t.position))
      closestToFarM = Math.min(closestToFarM, distance(t.position, far))
      maxAltitudeM = Math.max(maxAltitudeM, -down)
    }
    return t
  }
  const until = async (check: (sample: ReturnType<typeof observe>) => boolean, timeoutMs: number, reason: string) => {
    const deadline = performance.now() + timeoutMs
    for (;;) {
      const sample = observe()
      if (check(sample)) return sample
      assert(performance.now() < deadline, `${reason}: ${JSON.stringify({ sample, modes, messages: p.messages().map(message => message.text) })}`)
      await Bun.sleep(50)
    }
  }
  await until(() => p.snapshot().missionProgress?.state === 'not-started', 3000, 'The transferred mission was not reported')
  assert.equal(observe().armed, false)
  await profile.start(p)
  await until(s => s.armed && s.mode === 'mission', 3000, 'Mission did not start')
  const down = await until(s => !s.armed, 200_000, 'The vehicle did not land and disarm')
  const trueLanding = await truth?.() ?? null, landing = trueLanding ?? down.position
  return {
    modes, deepestM, closestToFarM, maxAltitudeM, leftMission: left as typeof left | null, modeAfterDisarm: down.mode, landed: down.position, trueLanding,
    fromHomeM: distance(landing, home), fromRallyM: distance(landing, rally), messages: p.messages().map(({ severity, text }) => ({ severity, text })), minimumReservePercent: 30,
  }
}

/**
 * Flies one plan across a fence in the isolated simulator. With `report` the vehicle has to finish the
 * plan, with `return` it has to leave and land on the rally point. Nothing else differs between the two.
 */
export async function flyFencedMission(adapter: Adapter, driver: AutopilotDriverId, flight: FenceFlight, truth?: Truth) {
  if (flight === 'height-report' || flight === 'height-return') return flyHeightLimit(adapter, driver, flight === 'height-report' ? 'report' : 'return', truth)
  if (flight === 'overlap') return flyOverlap(adapter, driver, truth)
  if (flight === 'area-report' || flight === 'area-return') return flyStayInside(adapter, driver, flight === 'area-report' ? 'report' : 'return', truth)
  const p = adapter.protocol, profile = flightProfiles[driver], { shared, action, values } = settings[driver]
  const clear = flight === 'clear', response: Reaction = flight.endsWith('report') ? 'report' : 'return'
  const loaded: (keyof typeof shapes)[] = clear ? ['circle', 'notch'] : [flight.startsWith('notch') ? 'notch' : flight.startsWith('block') ? 'block' : 'circle']
  const regions = loaded.map(shape => shapes[shape].region)
  const insideM = (position: { north: number, east: number }) => Math.max(...loaded.map(shape => shapes[shape].insideM(position)))
  const points: RallyPoint[] = [{ ...at(...rally), frame: 6, altitudeM: 0 }]
  assert.equal((await p.uploadFence(regions)).accepted, true)
  assert.equal((await p.uploadRally(points)).accepted, true)
  assert.deepEqual((await p.downloadFence()).map(({ kind, rule }) => [kind, rule]), regions.map(({ kind, rule }) => [kind, rule]))
  assert.equal((await p.downloadRally()).length, 1)
  const written = []
  for (const [id, value] of [...Object.entries(shared), [action, values[response]] as const]) written.push(await write(p, id, value))

  const plan = (way: readonly Place[]) => planOf(driver, [home, ...way, far, ...way.toReversed(), home].map(place => waypoint(driver, place)))
  const straight = plan([]), items = clear ? plan(detour) : straight
  const check = (checked: readonly MissionItem[]) => checkRouteAgainstFence(checked, regions, { driver, start: at(...home), marginM })
  // The driver's own check has to name both straight crossings, for every region, before the vehicle flies anything.
  const crossing = check(straight), farIndex = straight.findIndex(item => item.command === 16 && item.latitudeDeg === at(...far).latitudeDeg)
  assert.deepEqual(crossing.blocked.map(leg => [leg.fromIndex, leg.toIndex, leg.region, leg.clearanceM]),
    [farIndex - 1, farIndex].flatMap(from => regions.map((_, region) => [from, from + 1, region, 0])))
  assert.deepEqual(crossing.unchecked, [])
  const route = clear ? check(items) : crossing
  assert.equal(route.clear, clear, JSON.stringify(route))
  assert.deepEqual(await p.uploadMission(items), { count: items.length, accepted: true })
  if (profile.requestProgress) await p.setMessageRate(42, 5)

  const { deepestM: deepestInsideM, ...flown } = await followMission(adapter, driver, insideM, 20, truth), { modes, closestToFarM } = flown
  const result = { shape: loaded.join('+'), response, settings: written, items: items.length, route, deepestInsideM, ...flown }
  const facts = JSON.stringify(result)
  if (clear) {
    // Negative depth is the distance kept. The fence was set to return, so any crossing would have ended the plan.
    assert(!modes.includes('rtl'), `The fence sent the vehicle back from a clear route: ${facts}`)
    assert(plannedGapM + deepestInsideM < marginM, `The vehicle used up the margin the check was given: ${facts}`)
    assert(closestToFarM < 2.5, `The vehicle did not reach the far place: ${facts}`)
    assert(result.fromHomeM < profile.toleranceM, `The plan did not end at home: ${facts}`)
  }
  else if (response === 'report') {
    assert(!modes.includes('rtl'), `A fence that only reports sent the vehicle back: ${facts}`)
    assert(deepestInsideM > 4.5 && closestToFarM < 2.5, `The plan did not cross the forbidden ground: ${facts}`)
    assert(result.fromHomeM < profile.toleranceM, `The plan did not end at home: ${facts}`)
  }
  else {
    assert(modes.includes('rtl') && result.leftMission, `The fence did not send the vehicle back: ${facts}`)
    // It has to act because it crossed the edge, and stop well short of where the same plan flies without it.
    assert(deepestInsideM > 0 && deepestInsideM < 4.5, `Unexpected depth past the edge: ${facts}`)
    assert(closestToFarM > 10, `The vehicle kept flying the plan: ${facts}`)
    assert(result.fromRallyM < profile.toleranceM, `The vehicle did not land on the rally point: ${facts}`)
  }
  return result
}

/** PX4 takes a plan with a forbidden place, names that place and then refuses to start. */
async function refusedStart(adapter: Adapter, itemIndex: number) {
  const p = adapter.protocol, place = `Geofence violation for waypoint ${itemIndex + 1}`
  const deadline = performance.now() + 5000
  let message: string | undefined
  while (!(message = p.messages().find(({ text }) => text.includes(place))?.text)) {
    assert(performance.now() < deadline, `PX4 did not name the forbidden place: ${JSON.stringify(p.messages().map(({ text }) => text))}`)
    await Bun.sleep(50)
  }
  await p.arm()
  const error = await p.setMode('mission').then(() => null, (reason: unknown) => reason)
  assert(error instanceof DriverProtocolError && error.code === 'rejected', `PX4 did not refuse to start: ${String(error)}`)
  const still = adapter.read()
  assert(still && still.mode !== 'mission' && -still.position.down < 1, `The vehicle left the ground: ${JSON.stringify(still)}`)
  await p.disarm()
  return { message, error: error.message }
}

/**
 * Flies a plan that climbs through a height limit. ArduCopter takes the plan and reacts in the air.
 * PX4 takes the transfer, then finds the place above the limit and must not start. It flies the plan once the limit is raised.
 */
async function flyHeightLimit(adapter: Adapter, driver: AutopilotDriverId, response: Reaction, truth?: Truth) {
  const p = adapter.protocol, profile = flightProfiles[driver], { shared, action, values } = settings[driver]
  const limit = driver === 'px4' ? 'GF_MAX_VER_DIST' : 'FENCE_ALT_MAX'
  assert.equal((await p.uploadFence([])).accepted, true)
  assert.equal((await p.uploadRally([{ ...at(...rally), frame: 6, altitudeM: 0 }])).accepted, true)
  const written = []
  // Only the height limit is left on, so nothing else can explain what the vehicle does.
  for (const [id, value] of [...Object.entries(shared), ...driver === 'ardupilot' ? [['FENCE_TYPE', 1] as const] : [], [limit, limitM] as const, [action, values[response]] as const]) written.push(await write(p, id, value))
  const items = planOf(driver, [waypoint(driver, home), waypoint(driver, far, tallM), waypoint(driver, home)])
  // The driver's own check has to name the one place that is too high, and nothing once the limit is raised.
  const heights = checkHeightLimit(items, { driver, limitM, marginM: heightMarginM }), tallIndex = items.findIndex(item => 'altitudeM' in item && item.altitudeM === tallM)
  assert.deepEqual(heights.blocked, [{ index: tallIndex, heightM: tallM, clearanceM: limitM - tallM }])
  assert.equal(checkHeightLimit(items, { driver, limitM: raisedLimitM, marginM: heightMarginM }).clear, true)
  await settingsTaken(driver)
  assert.deepEqual(await p.uploadMission(items), { count: items.length, accepted: true })

  let refused: { message: string, error: string } | null = null
  if (driver === 'px4') {
    refused = await refusedStart(adapter, tallIndex)
    // PX4 does not check a stored plan again when a setting changes, so the plan is removed and sent again.
    written.push(await write(p, limit, raisedLimitM))
    await settingsTaken(driver)
    assert.equal((await p.uploadMission([])).accepted, true)
    assert.deepEqual(await p.uploadMission(items), { count: items.length, accepted: true })
  }
  if (profile.requestProgress) await p.setMessageRate(42, 5)

  const { deepestM: highestPastLimitM, ...flown } = await followMission(adapter, driver, ({ down }) => -down - limitM, 24, truth)
  const result = { shape: 'height', response, settings: written, items: items.length, limitM, heights, refused, highestPastLimitM, ...flown }
  const facts = JSON.stringify(result), returned = flown.modes.includes('rtl')
  if (driver === 'px4' || response === 'report') {
    assert(!returned, `The vehicle was sent back: ${facts}`)
    assert(highestPastLimitM > 2 && flown.closestToFarM < 2.5, `The plan did not climb past the limit: ${facts}`)
    assert(flown.fromHomeM < profile.toleranceM, `The plan did not end at home: ${facts}`)
  }
  else {
    assert(returned && flown.leftMission, `The limit did not send the vehicle back: ${facts}`)
    assert(highestPastLimitM > 0 && highestPastLimitM < 2, `Unexpected height past the limit: ${facts}`)
    assert(flown.closestToFarM > 10, `The vehicle kept flying the plan: ${facts}`)
    assert(flown.fromRallyM < profile.toleranceM, `The vehicle did not land on the rally point: ${facts}`)
  }
  return result
}

/**
 * Flies a plan with one place outside a circle to stay inside, while a second region is loaded that it never touches.
 * ArduCopter reacts in the air. PX4 must not start, and has to accept the stored plan once only a wider circle is sent.
 */
async function flyStayInside(adapter: Adapter, driver: AutopilotDriverId, response: Reaction, truth?: Truth) {
  const p = adapter.protocol, profile = flightProfiles[driver], { shared, action, values } = settings[driver]
  const regions = areaRegions(areaM)
  assert.equal((await p.uploadFence(regions)).accepted, true)
  assert.equal((await p.uploadRally([{ ...at(...rally), frame: 6, altitudeM: 0 }])).accepted, true)
  assert.deepEqual((await p.downloadFence()).map(({ kind, rule }) => [kind, rule]), regions.map(({ kind, rule }) => [kind, rule]))
  const written = []
  for (const [id, value] of [...Object.entries(shared), [action, values[response]] as const]) written.push(await write(p, id, value))
  const items = planOf(driver, [home, far, home].map(place => waypoint(driver, place)))
  const farIndex = items.findIndex(item => item.command === 16 && item.latitudeDeg === at(...far).latitudeDeg)
  const check = (radius: number) => checkRouteAgainstFence(items, areaRegions(radius), { driver, start: at(...home), marginM })
  // The driver's own check has to name both legs to the outside place, and only for the circle to stay inside.
  const route = check(areaM)
  assert.deepEqual(route.blocked.map(leg => [leg.fromIndex, leg.toIndex, leg.region, leg.clearanceM]), [[farIndex - 1, farIndex, 0, 0], [farIndex, farIndex + 1, 0, 0]])
  assert.equal(check(widerAreaM).clear, true)
  await settingsTaken(driver)
  assert.deepEqual(await p.uploadMission(items), { count: items.length, accepted: true })

  let refused: { message: string, error: string } | null = null
  if (driver === 'px4') {
    refused = await refusedStart(adapter, farIndex)
    assert.equal((await p.uploadFence(areaRegions(widerAreaM))).accepted, true)
  }
  if (profile.requestProgress) await p.setMessageRate(42, 5)

  const { deepestM: farthestOutsideM, ...flown } = await followMission(adapter, driver, position => distance(position, areaCenter) - areaM, 20, truth)
  const result = { shape: 'area', regions: regions.length, response, settings: written, items: items.length, route, areaM, refused, farthestOutsideM, ...flown }
  const facts = JSON.stringify(result), returned = flown.modes.includes('rtl')
  if (driver === 'px4' || response === 'report') {
    assert(!returned, `The vehicle was sent back: ${facts}`)
    assert(farthestOutsideM > 8 && flown.closestToFarM < 2.5, `The plan did not leave the circle: ${facts}`)
    assert(flown.fromHomeM < profile.toleranceM, `The plan did not end at home: ${facts}`)
  }
  else {
    assert(returned && flown.leftMission, `The circle did not send the vehicle back: ${facts}`)
    assert(farthestOutsideM > 0 && farthestOutsideM < 4.5, `Unexpected distance outside the circle: ${facts}`)
    assert(flown.closestToFarM > 5, `The vehicle kept flying the plan: ${facts}`)
    assert(flown.fromRallyM < profile.toleranceM, `The vehicle did not land on the rally point: ${facts}`)
  }
  return result
}

/**
 * Two overlapping circles to stay inside, with home in only one of them. ArduCopter asks for both, so it must not arm
 * until a setting accepts either one. PX4 stores both and drops the one without home, which then limits nothing.
 */
async function flyOverlap(adapter: Adapter, driver: AutopilotDriverId, truth?: Truth) {
  const p = adapter.protocol, profile = flightProfiles[driver], { shared, action, values } = settings[driver]
  const second: GeofenceRegion = { kind: 'circle', rule: 'stay-inside', center: at(...secondCenter), radiusM: areaM }
  const regions = [areaRegions(areaM)[0]!, second], shapesOf = (list: readonly GeofenceRegion[]) => list.map(({ kind, rule }) => [kind, rule])
  const reported = async (text: string) => {
    const deadline = performance.now() + 5000
    for (;;) {
      const found = p.messages().find(message => message.text.includes(text))
      if (found) return found.text
      assert(performance.now() < deadline, `No message with "${text}": ${JSON.stringify(p.messages().map(message => message.text))}`)
      await Bun.sleep(50)
    }
  }
  if (driver === 'px4') {
    // The driver knows that PX4 would ignore the second circle, and leaves the stored fence alone.
    await assert.rejects(p.uploadFence(regions), (error: unknown) => error instanceof DriverProtocolError && error.message.includes('ignore fence region 1,'))
    assert.deepEqual(await p.downloadFence(), [])
  }
  assert.equal((await p.uploadFence(regions, { allowIgnoredRegions: true })).accepted, true)
  assert.equal((await p.uploadRally([{ ...at(...rally), frame: 6, altitudeM: 0 }])).accepted, true)
  const written = []
  for (const [id, value] of [...Object.entries(shared), ...driver === 'ardupilot' ? [['FENCE_OPTIONS', 0] as const] : [], [action, values.return] as const]) written.push(await write(p, id, value))
  const items = planOf(driver, [home, far, home].map(place => waypoint(driver, place)))
  // The driver's own check asks for every circle, so it has to name both.
  const route = checkRouteAgainstFence(items, regions, { driver, start: at(...home), marginM })
  assert.deepEqual([...new Set(route.blocked.map(leg => leg.region))].sort(), [0, 1])
  // Long enough for either firmware to check where it stands against the new fence.
  await Bun.sleep(1500)
  assert.deepEqual(await p.uploadMission(items), { count: items.length, accepted: true })

  let refused: { message: string, error: string }, dropped: string | null = null
  if (driver === 'px4') {
    dropped = await reported('Geofence invalid, doesn\'t contain Home position')
    // It names the place outside the first circle, and not an earlier one that is outside the second.
    refused = await refusedStart(adapter, items.findIndex(item => item.command === 16 && item.latitudeDeg === at(...far).latitudeDeg))
    // Only the circle without home is left, so any limit it still sets would keep the vehicle on the ground.
    assert.equal((await p.uploadFence([second], { allowIgnoredRegions: true })).accepted, true)
  }
  else {
    const error = await p.arm().then(() => null, (reason: unknown) => reason)
    assert(error instanceof DriverProtocolError && error.code === 'rejected' && adapter.read()?.armed === false, `The vehicle did not refuse to arm: ${String(error)}`)
    refused = { message: await reported('breaching'), error: error.message }
    written.push(await write(p, 'FENCE_OPTIONS', 2))
  }
  const stored = await p.downloadFence()
  assert.deepEqual(shapesOf(stored), shapesOf(driver === 'px4' ? [second] : regions))
  await Bun.sleep(1500)
  if (profile.requestProgress) await p.setMessageRate(42, 5)

  // Negative while the vehicle is inside. ArduCopter may be in either circle, PX4 has only the second one stored.
  const outsideM = (position: Position) => Math.min(driver === 'px4' ? Infinity : distance(position, areaCenter), distance(position, secondCenter)) - areaM
  const { deepestM: farthestOutsideM, ...flown } = await followMission(adapter, driver, outsideM, 20, truth)
  const result = { shape: 'overlap', regions: regions.length, response: 'return', settings: written, items: items.length, route, areaM, refused, dropped, storedRegions: stored.length, farthestOutsideM, ...flown }
  const facts = JSON.stringify(result)
  assert(!flown.modes.includes('rtl') && flown.closestToFarM < 2.5, `The plan was not finished: ${facts}`)
  assert(driver === 'px4' ? farthestOutsideM > 10 : farthestOutsideM < 0, `Unexpected distance to the circles: ${facts}`)
  assert(flown.fromHomeM < profile.toleranceM, `The plan did not end at home: ${facts}`)
  return result
}
