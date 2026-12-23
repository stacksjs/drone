import assert from 'node:assert/strict'
import type { createArduPilotDriver, MissionItem } from '../resources/functions/drone/drivers'
import { defaultLimits } from '../resources/functions/drone/safety'

const metersPerDegree = 6378137 * Math.PI / 180, altitudeM = 12
const at = (north: number, east: number) => ({ latitudeDeg: 1 + north / metersPerDegree, longitudeDeg: 1 + east / (metersPerDegree * Math.cos(Math.PI / 180)) })
/** Metres north and east of home. Item 6 starts the leg that is interrupted. */
const stops: Record<number, [north: number, east: number]> = { 3: [20, 0], 4: [20, 10], 6: [0, 24], 7: [0, 0] }
const waypoint = (index: number) => ({ command: 16, frame: 6, ...at(...stops[index]!), altitudeM } as const)

export const flownMission: readonly MissionItem[] = Object.freeze([
  { command: 16, frame: 5, latitudeDeg: 1, longitudeDeg: 1, altitudeM: 10 },
  { command: 22, frame: 6, ...at(0, 0), altitudeM },
  { command: 178, speedMps: 2 },
  waypoint(3),
  { command: 19, frame: 6, ...at(...stops[4]!), altitudeM, holdSeconds: 4 },
  { command: 93, delaySeconds: 3 },
  waypoint(6),
  waypoint(7),
  { command: 21, frame: 6, ...at(0, 0), altitudeM: 0 },
])
const interrupted = 6, travelItems = [3, 4, 6, 7]

/** Flies the uploaded plan in the isolated simulator, interrupts one leg and lets the plan finish. */
export async function flyUploadedMission(adapter: Awaited<ReturnType<typeof createArduPilotDriver>>) {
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
    // Disarming rewinds the plan to item 1. That report can arrive before the disarmed heartbeat.
    landed ||= travelling && (!t.armed || (order.at(-1) === flownMission.length - 1 && progress?.currentIndex === 1))
    if (progress && !landed) {
      if (order.at(-1) !== progress.currentIndex) { order.push(progress.currentIndex); console.error('SITL mission item', progress.currentIndex, progress.state) }
      travelling ||= progress.currentIndex >= 3
      const stop = stops[progress.currentIndex]
      if (stop) nearest[progress.currentIndex] = Math.min(nearest[progress.currentIndex] ?? Infinity, Math.hypot(north - stop[0], east - stop[1]))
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
  assert.deepEqual(await p.uploadMission(flownMission), { count: flownMission.length, accepted: true })
  await p.setMessageRate(42, 5)
  const waiting = await until(s => s.progress !== null, 3000, 'No mission progress')
  assert(!waiting.armed)
  assert.deepEqual([waiting.progress!.itemCount, waiting.progress!.state], [flownMission.length - 1, 'not-started'])
  await p.sendCommand(176, [1, 4])
  await until(s => s.mode === 'guided', 3000, 'Guided unavailable')
  await p.sendCommand(400, [1])
  await until(s => s.armed, 3000, 'Simulator did not arm')
  await p.sendCommand(300)
  await until(s => s.mode === 'mission' && s.progress?.state === 'active', 3000, 'Mission did not start')

  await until(s => s.progress?.currentIndex === interrupted && s.speed > 1.5, 90_000, 'Interrupted leg not reached')
  await p.sendCommand(193, [0])
  const stopped = await until(s => s.speed < 0.15, 8000, 'Mission did not pause')
  const heldFrom = performance.now()
  let maxDriftM = 0
  while (performance.now() - heldFrom < 6000) {
    const s = observe()
    assert.equal(s.progress?.currentIndex, interrupted)
    maxDriftM = Math.max(maxDriftM, Math.hypot(s.position.north - stopped.position.north, s.position.east - stopped.position.east))
    await Bun.sleep(50)
  }
  assert(maxDriftM < 0.5, `Paused vehicle moved ${maxDriftM} m`)
  const goal = stops[interrupted]!, remainingM = Math.hypot(stopped.position.north - goal[0], stopped.position.east - goal[1])
  assert(remainingM > 5, 'Paused too close to its waypoint to prove anything')
  const reportedWhilePaused = observe().progress!.state
  assert.equal(reportedWhilePaused, 'paused')
  const resumed = await p.resumeMission(interrupted)
  await until(s => s.speed > 1 && s.progress?.state === 'active', 8000, 'Mission did not move again')

  const down = await until(s => !s.armed, 120_000, 'Mission did not land and disarm')
  assert(Math.hypot(down.position.north, down.position.east) < 1 && Math.abs(down.position.down) < 1)
  assert.equal(order.at(-1), flownMission.length - 1, 'Disarmed before the landing item')
  // ArduCopter does not report completion here. It selects item 1 again and keeps saying `active`.
  const rewound = await until(s => s.progress?.currentIndex === 1, 3000, 'Plan was not rewound')
  assert.equal(rewound.armed, false)
  for (const index of travelItems) assert(nearest[index]! < 2.5, `Item ${index} missed by ${nearest[index]} m`)
  assert(order.every((index, i) => i === 0 || index > order[i - 1]!) && travelItems.every(index => order.includes(index)), `Items flown out of order: ${order}`)
  assert(maxSpeedMps < 2.5, `Speed change ignored: ${maxSpeedMps} m/s`)
  return {
    items: flownMission.length, order, modes, nearestM: nearest, maxSpeedMps, maxAltitudeM, elapsedMs: Math.round(performance.now() - started),
    pause: { item: interrupted, maxDriftM, remainingM, reportedWhilePaused, resumed }, landed: down.position, afterDisarm: rewound.progress, minimumReservePercent: 30,
  }
}
