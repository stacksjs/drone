import assert from 'node:assert/strict'
import type { createArduPilotDriver, MissionItem } from '../resources/functions/drone/drivers'
import { DriverProtocolError } from '../resources/functions/drone/drivers/protocol'
import { normalizeMissionItem } from '../resources/functions/drone/drivers/mission-items'
import { defaultLimits } from '../resources/functions/drone/safety'
import { at, flightProfiles } from './uploaded-mission-flight'

const altitudeM = 12, speedMps = 2
/** Two turns around a wide circle, then one around a small one. Metres north and east of home. */
const circles = [
  { index: 3, center: [16, 0], radiusM: 10, turns: 2 },
  { index: 4, center: [0, 14], radiusM: 5, turns: 1 },
] as const
export const turnDirections = ['clockwise', 'counterclockwise'] as const
const landIndex = 5
/** A stored place keeps seven decimals, about a centimetre. */
const place = (north: number, east: number) => {
  const { latitudeDeg, longitudeDeg } = at(north, east)
  return { latitudeDeg: Math.round(latitudeDeg * 1e7) / 1e7, longitudeDeg: Math.round(longitudeDeg * 1e7) / 1e7 }
}
/** A circle counts from the first position this close to its edge, after the straight flight towards it. */
const onEdgeM = 1

/**
 * Flies whole turns on simulated ArduCopter and measures them from the reported positions. PX4 has no such item.
 * This firmware ignores the direction in the plan and uses the sign of CIRCLE_RATE, so the driver first has to
 * refuse a plan with one circle the other way.
 */
export async function flyTurns(adapter: Pick<Awaited<ReturnType<typeof createArduPilotDriver>>, 'protocol' | 'read'>, direction: typeof turnDirections[number]) {
  const p = adapter.protocol, profile = flightProfiles.ardupilot, order: number[] = []
  const planOf = (directions: readonly typeof direction[]): MissionItem[] => [
    { command: 16, frame: 5, latitudeDeg: 1, longitudeDeg: 1, altitudeM: 10 }, { command: 22, frame: 6, ...place(0, 0), altitudeM }, { command: 178, speedMps },
    ...circles.map(({ center, radiusM, turns }, i) => ({ command: 18, frame: 6, ...place(center[0], center[1]), altitudeM, turns, radiusM, direction: directions[i]! } as const)),
    { command: 21, frame: 6, ...place(0, 0), altitudeM: 0 },
  ]
  const items = planOf([direction, direction]), other = direction === 'clockwise' ? 'counterclockwise' : 'clockwise'
  const flown = circles.map(circle => ({ ...circle, sweptDeg: 0, farthestFromEdgeM: 0, fastestMps: 0, lastBearing: null as number | null }))
  let landed = false
  const observe = () => {
    const t = adapter.read()
    assert(t && t.positionHealthy && !p.faulted && t.batteryPercent >= 30, 'Lost simulated telemetry or battery reserve')
    const ageMs = performance.now() - t.receivedAtMs, { north, east, down } = t.position
    assert(ageMs >= 0 && ageMs <= defaultLimits.maxTelemetryAgeMs, `Stale telemetry at ${ageMs} ms`)
    assert(Math.hypot(north, east) < 32 && -down < 15, 'Outside the planned area')
    const index = t.armed && t.mode === 'mission' && !landed ? p.snapshot().missionProgress?.currentIndex : undefined
    if (index !== undefined && order.at(-1) !== index) { order.push(index); console.error('SITL mission item', index) }
    landed ||= order.at(-1) === landIndex && !t.armed
    const circle = flown.find(item => item.index === index)
    if (circle) {
      const fromNorth = north - circle.center[0], fromEast = east - circle.center[1], fromEdgeM = Math.abs(Math.hypot(fromNorth, fromEast) - circle.radiusM)
      if (circle.lastBearing !== null || fromEdgeM < onEdgeM) {
        const bearing = Math.atan2(fromEast, fromNorth) * 180 / Math.PI
        // Clockwise is positive, seen from above.
        if (circle.lastBearing !== null) circle.sweptDeg += ((bearing - circle.lastBearing) % 360 + 540) % 360 - 180
        circle.lastBearing = bearing
        circle.farthestFromEdgeM = Math.max(circle.farthestFromEdgeM, fromEdgeM)
        circle.fastestMps = Math.max(circle.fastestMps, Math.hypot(t.velocity.north, t.velocity.east))
      }
    }
    return t
  }
  const until = async (check: (sample: ReturnType<typeof observe>) => boolean, timeoutMs: number, reason: string) => {
    const deadline = performance.now() + timeoutMs
    for (;;) {
      const sample = observe()
      if (check(sample)) return sample
      assert(performance.now() < deadline, `${reason}: ${JSON.stringify({ sample, order, flown })}`)
      await Bun.sleep(50)
    }
  }
  const rate = await p.readParameter('CIRCLE_RATE'), rateDegS = direction === 'clockwise' ? Math.abs(rate.value) : -Math.abs(rate.value)
  if (rateDegS !== rate.value) await p.writeParameter('CIRCLE_RATE', rateDegS, rate.type)
  const refused = await p.uploadMission(planOf([direction, other])).then(() => null, (error: unknown) => error)
  assert(refused instanceof DriverProtocolError && refused.code === 'unavailable' && refused.message.includes(`${direction} in item 4,`), `The wrong direction was not refused: ${String(refused)}`)
  assert.deepEqual(await p.uploadMission(items), { count: items.length, accepted: true })
  // ArduCopter keeps its own home in the first item. Everything after it must read back exactly.
  assert.deepEqual((await p.downloadMission()).slice(1), items.slice(1).map(normalizeMissionItem))
  await p.setMessageRate(42, 5)
  await until(() => p.snapshot().missionProgress?.state === 'not-started', 3000, 'The transferred mission was not reported')
  assert.equal(observe().armed, false)
  await profile.start(p)
  await until(s => s.armed && s.mode === 'mission', 3000, 'Mission did not start')
  const down = await until(s => !s.armed, 240_000, 'The vehicle did not land and disarm')
  const messages = p.messages().map(message => message.text), measured = flown.map(({ lastBearing: _, ...circle }) => circle)
  const result = { shape: 'turns', direction, circleRateDegS: rateDegS, refused: refused.message, items: items.length, requestedSpeedMps: speedMps, order, circles: measured, landed: down.position, messages, minimumReservePercent: 30 }
  const facts = JSON.stringify(result)
  assert.deepEqual(order.filter(index => index >= circles[0].index), [3, 4, 5], `Items flown out of order: ${facts}`)
  for (const circle of measured) {
    const wanted = circle.turns * 360 * (direction === 'clockwise' ? 1 : -1)
    assert(Math.abs(circle.sweptDeg - wanted) < 45, `Not ${circle.turns} turns ${direction}: ${facts}`)
    assert(circle.farthestFromEdgeM < 2, `Left the circle: ${facts}`)
  }
  assert(messages.some(text => text.includes('starting circle 2/2')), `The vehicle did not count its turns: ${facts}`)
  assert(Math.hypot(down.position.north, down.position.east) < profile.toleranceM, `The plan did not end at home: ${facts}`)
  return result
}
