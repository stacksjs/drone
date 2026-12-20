import { expect, test } from 'bun:test'
import type { MissionObservation } from '../../resources/functions/drone/missions/engine'
import type { NavigationMap } from '../../resources/functions/drone/navigation/perception'
import type { SensorVector } from '../../resources/functions/drone/sensors/types'
import { createNavigator } from '../../resources/functions/drone/navigation/navigator'
import type { TerrainGrid } from '../../resources/functions/drone/navigation/terrain'
import { terrainGridHighestDown } from '../../resources/functions/drone/navigation/terrain'

const reference = '55:0,0,0,0,0'
const baseMap: NavigationMap = { version: 1, evidence: 'modeled-range', sequence: 1, reference, capturedAtMs: 1000, receivedAtMs: 1060, latencyMs: 60, clockUncertaintyMs: 1, uncertaintyM: 0.045, coverage: { centerM: [3, 0, -1.8], radiusM: 9 }, obstacles: [], terrain: { northSlope: 0, eastSlope: 0, downAtOriginM: 0 }, landing: { id: 'pad', positionM: [0, 0, 0] } }
/** Flat ground with a 1.5 m ridge across north 3 to 4 m, on a 0.5 m grid from -2 to 10 m north. */
const ridge: TerrainGrid = (() => {
  const rows = 25, columns = 13, downM: number[] = []
  for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) { const north = -2 + r * 0.5; downM.push(north >= 3 && north <= 4 ? -1.5 : 0) }
  return { kind: 'grid', originM: [-2, -3], cellM: 0.5, rows, columns, downM }
})()
const observation = (nowMs: number, positionM: SensorVector): MissionObservation => ({ kind: 'simulation', nowMs, reference, origin: { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 }, healthy: true, positionM, velocityMps: [0, 0, 0], authority: 'autonomous', batteryPercent: 90, onGround: false })

/** Steps the navigator every 20 ms with a fresh map, and the vehicle tracking each command exactly. */
function fly(withTerrain: boolean, goalM: SensorVector = [6, 0, -1.2]) {
  const navigator = createNavigator({ fenceRadiusM: 12, minDownM: -5, ...(withTerrain ? { terrain: { grid: ridge, footprintM: 0.5, maximumGrade: 0.6 } } : {}) })
  let position: SensorVector = [0, 0, -1.2], last = null as ReturnType<typeof navigator.step> | null
  const commands: SensorVector[] = []
  for (let i = 0; i < 1200; i++) {
    const nowMs = 1060 + i * 20
    last = navigator.step(observation(nowMs, position), { ...structuredClone(baseMap), sequence: i + 1, capturedAtMs: nowMs - 60, receivedAtMs: nowMs }, { mode: 'route', goalM, clearanceM: 1.2 })
    if (last.state !== 'navigating') break
    position = [...last.targetM!] as SensorVector
    commands.push(position)
  }
  return { last: last!, commands, position }
}
const heightAboveRidge = (p: SensorVector) => terrainGridHighestDown(ridge, [p[0], p[1]], 0.25)! - p[2]

test('a route over a ridge climbs before it and keeps the clearance throughout', () => {
  const { last, commands, position } = fly(true)
  expect(last.state).toBe('navigating')
  expect(Math.hypot(position[0] - 6, position[1])).toBeLessThan(0.05)
  // Every commanded point keeps the 1.2 m clearance over the ridge-aware footprint.
  expect(Math.min(...commands.map(heightAboveRidge))).toBeGreaterThan(1.2 - 1e-9)
  // The climb starts ahead of the ridge at the grade limit instead of meeting it.
  const beforeRidge = commands.find(p => p[0] >= 2.5)!
  expect(beforeRidge[2]).toBeLessThan(-1.5)
  // Past the ridge it descends to the flat clearance plus the profile's half-sample grade allowance, 0.6 x 0.25 m.
  expect(position[2]).toBeCloseTo(-1.35, 9)
})

test('without the grid the planar map leaves the route below the ridge clearance', () => {
  const { commands } = fly(false)
  expect(Math.min(...commands.map(heightAboveRidge))).toBeLessThan(0)
})

test('a goal off the grid and a profile above the fence ceiling are refused', () => {
  expect(fly(true, [6, 4, -1.2]).last.reason).toBe('navigation-terrain-unmapped')
  const tall: TerrainGrid = { ...ridge, downM: ridge.downM.map(n => n === 0 ? 0 : -4.5) }
  const navigator = createNavigator({ fenceRadiusM: 12, minDownM: -5, terrain: { grid: tall, footprintM: 0.5, maximumGrade: 0.6 } })
  expect(navigator.step(observation(1060, [0, 0, -1.2]), baseMap, { mode: 'route', goalM: [6, 0, -1.2], clearanceM: 1.2 }).reason).toBe('navigation-terrain-ceiling')
  expect(() => createNavigator({ fenceRadiusM: 12, minDownM: -5, terrain: { grid: ridge, footprintM: 0.1, maximumGrade: 0.6 } })).toThrow('Invalid navigation terrain')
})
