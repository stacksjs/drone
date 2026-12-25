import assert from 'node:assert/strict'
import type { createPx4Driver, GeofenceRegion, MissionItem, RallyPoint } from '../resources/functions/drone/drivers'
import type { AutopilotDriverId } from '../resources/functions/drone/drivers/profiles'
import { checkRouteAgainstFence } from '../resources/functions/drone/drivers/route-fence'
import { defaultLimits } from '../resources/functions/drone/safety'
import { at, flightProfiles } from './uploaded-mission-flight'

type Place = readonly [north: number, east: number]
type Reaction = 'report' | 'return'
/** Each shape is flown twice. Between those two flights only the response differs. */
export const fenceFlights = ['report', 'return', 'notch-report', 'notch-return'] as const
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
const distance = (from: { north: number, east: number }, to: Place) => Math.hypot(from.north - to[0], from.east - to[1])

/**
 * Two fences that forbid the same stretch of the leg. `insideM` is how far a position is past the nearest edge,
 * and at most 6 m on the planned line for both.
 */
const shapes: Record<'circle' | 'notch', { region: GeofenceRegion, insideM: (position: { north: number, east: number }) => number }> = {
  circle: {
    region: { kind: 'circle', rule: 'stay-outside', center: at(...closed), radiusM },
    insideM: position => radiusM - distance(position, closed),
  },
  notch: {
    region: { kind: 'polygon', rule: 'stay-inside', vertices: corners.map(place => at(...place)) },
    insideM: ({ north, east }) => Math.min(north - 14, 26 - north, east + 6),
  },
}

/** `action` is the only setting that differs between the two flights. */
const settings: Record<AutopilotDriverId, { shared: Record<string, number>, action: string, values: Record<Reaction, number> }> = {
  ardupilot: { shared: { FENCE_ENABLE: 1 }, action: 'FENCE_ACTION', values: { report: 0, return: 1 } },
  // PX4 returns at 60 m and waits at 30 m by default, which is far above this small area.
  px4: { shared: { RTL_RETURN_ALT: 15, RTL_DESCEND_ALT: 10 }, action: 'GF_ACTION', values: { report: 1, return: 3 } },
}

/**
 * Flies one plan across a fence in the isolated simulator. With `report` the vehicle has to finish the
 * plan, with `return` it has to leave and land on the rally point. Nothing else differs between the two.
 */
export async function flyFencedMission(adapter: Pick<Awaited<ReturnType<typeof createPx4Driver>>, 'protocol' | 'read'>, driver: AutopilotDriverId, flight: FenceFlight, truth?: () => Promise<{ north: number, east: number }>) {
  const p = adapter.protocol, profile = flightProfiles[driver], { shared, action, values } = settings[driver]
  const response: Reaction = flight.endsWith('report') ? 'report' : 'return', shape = flight.startsWith('notch') ? 'notch' : 'circle'
  const { region, insideM } = shapes[shape]
  const write = async (id: string, value: number) => {
    const current = await p.readParameter(id), written = await p.writeParameter(id, value, current.type)
    assert.equal(written.value, value)
    return { id, before: current.value, value }
  }
  const points: RallyPoint[] = [{ ...at(...rally), frame: 6, altitudeM: 0 }]
  assert.equal((await p.uploadFence([region])).accepted, true)
  assert.equal((await p.uploadRally(points)).accepted, true)
  const [stored, ...others] = await p.downloadFence()
  assert(stored && !others.length && stored.kind === region.kind && stored.rule === region.rule)
  assert.equal((await p.downloadRally()).length, 1)
  const written = []
  for (const [id, value] of [...Object.entries(shared), [action, values[response]] as const]) written.push(await write(id, value))

  const waypoint = (place: Place) => ({ command: 16, frame: 6, ...at(...place), altitudeM, ...driver === 'px4' ? { acceptanceRadiusM: 1 } : {} } as const)
  const items: MissionItem[] = [
    ...profile.home ? [{ command: 16, frame: 5, latitudeDeg: 1, longitudeDeg: 1, altitudeM: 10 } as const] : [],
    { command: 22, frame: 6, ...at(...home), altitudeM }, { command: 178, speedMps: 2 },
    waypoint(home), waypoint(far), waypoint(home), { command: 21, frame: 6, ...at(...home), altitudeM: 0 },
  ]
  // The driver's own check has to name both crossings before the vehicle accepts the same plan and flies them.
  const route = checkRouteAgainstFence(items, [region], { driver, start: at(...home), marginM: 1 }), farIndex = items.findIndex(item => item.command === 16 && item.latitudeDeg === at(...far).latitudeDeg)
  assert.deepEqual(route.blocked.map(leg => [leg.fromIndex, leg.toIndex, leg.clearanceM]), [[farIndex - 1, farIndex, 0], [farIndex, farIndex + 1, 0]])
  assert.deepEqual(route.unchecked, [])
  assert.deepEqual(await p.uploadMission(items), { count: items.length, accepted: true })
  if (profile.requestProgress) await p.setMessageRate(42, 5)

  const modes: string[] = []
  let deepestInsideM = -Infinity, closestToFarM = Infinity, maxAltitudeM = 0
  let left: { mode: string, north: number, east: number, insideM: number } | null = null, flying = false
  const observe = () => {
    const t = adapter.read()
    assert(t && t.positionHealthy && !p.faulted && t.batteryPercent >= 30, 'Lost simulated telemetry or battery reserve')
    const ageMs = performance.now() - t.receivedAtMs, { north, east, down } = t.position
    assert(ageMs >= 0 && ageMs <= defaultLimits.maxTelemetryAgeMs, `Stale telemetry at ${ageMs} ms`)
    assert(Math.hypot(north, east) < 36 && -down < 20, 'Outside the planned area')
    if (modes.at(-1) !== t.mode) { modes.push(t.mode); console.error('SITL mode', t.mode, north.toFixed(1), east.toFixed(1)) }
    if (t.armed) {
      flying ||= t.mode === 'mission'
      if (flying && t.mode !== 'mission') left ??= { mode: t.mode, north, east, insideM: insideM(t.position) }
      deepestInsideM = Math.max(deepestInsideM, insideM(t.position))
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
  const breach = left as typeof left | null
  const result = {
    shape, response, settings: written, items: items.length, route, modes, deepestInsideM, closestToFarM, maxAltitudeM, leftMission: breach,
    modeAfterDisarm: down.mode, landed: down.position, trueLanding, fromHomeM: distance(landing, home), fromRallyM: distance(landing, rally),
    messages: p.messages().map(({ severity, text }) => ({ severity, text })), minimumReservePercent: 30,
  }
  const facts = JSON.stringify(result)
  if (response === 'report') {
    assert(!modes.includes('rtl'), `A fence that only reports sent the vehicle back: ${facts}`)
    assert(deepestInsideM > 4.5 && closestToFarM < 2.5, `The plan did not cross the forbidden ground: ${facts}`)
    assert(result.fromHomeM < profile.toleranceM, `The plan did not end at home: ${facts}`)
  }
  else {
    assert(modes.includes('rtl') && breach, `The fence did not send the vehicle back: ${facts}`)
    // It has to act because it crossed the edge, and stop well short of where the same plan flies without it.
    assert(deepestInsideM > 0 && deepestInsideM < 4.5, `Unexpected depth past the edge: ${facts}`)
    assert(closestToFarM > 10, `The vehicle kept flying the plan: ${facts}`)
    assert(result.fromRallyM < profile.toleranceM, `The vehicle did not land on the rally point: ${facts}`)
  }
  return result
}
