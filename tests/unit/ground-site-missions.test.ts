import { expect, test } from 'bun:test'
import { createGroundProfile, planSiteCoverage, siteCoverageMissions } from '../../resources/functions/drone/vehicles/ground/index'
import type { SitePoint } from '../../resources/functions/drone/vehicles/ground/index'
import { validateVehicleMission } from '../../resources/functions/drone/missions/vehicle'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'

const lShape = planSiteCoverage({ boundaryM: [[1, -2], [6, -2], [6, 1], [3.5, 1], [3.5, 3], [1, 3]], swathM: 0.8, headlandM: 0.4, clearanceM: 0.2 })
const keepOut: SitePoint[][] = [[[12, -3], [16, -3], [16, 3], [12, 3]]]
const field = planSiteCoverage({ boundaryM: [[2, -10], [26, -10], [26, 10], [2, 10]], swathM: 1.2, headlandM: 1, clearanceM: 0.3, keepOutM: keepOut })
const waypointsOf = (missions: ReturnType<typeof siteCoverageMissions>) => missions.flatMap(m => m.tasks.filter(t => t.kind === 'waypoint').map(t => (t as { positionM: number[] }).positionM))

test('a small site becomes one valid mission that runs home with neutral output', () => {
  const missions = siteCoverageMissions(lShape, { idPrefix: 'site-l' })
  expect(missions).toHaveLength(1)
  expect(missions[0]!.tasks.map(t => t.kind)).toEqual(['start', 'payload', ...Array(missions[0]!.tasks.length - 5).fill('waypoint'), 'payload', 'return', 'stop'])
  const run = runVehicleSimulation(createGroundProfile('nominal', { mission: missions[0]! }), { scenario: 'nominal', seconds: 180 })
  expect(run.status).toBe('completed')
  expect(Math.hypot(run.finalTruthPositionM[0]!, run.finalTruthPositionM[1]!)).toBeLessThan(0.25)
  expect(run.board.actuators).toEqual([0, 0, 0, 1])
}, 120000)

test('a large field splits into a chain of valid missions that visits every waypoint once in order', () => {
  const missions = siteCoverageMissions(field, { idPrefix: 'site-field', keepOutM: keepOut, clearanceM: 0.3 })
  expect(missions.length).toBeGreaterThan(5)
  for (const [i, mission] of missions.entries()) {
    const { worstCaseMs } = validateVehicleMission(mission)
    expect(mission.tasks.length).toBeLessThanOrEqual(32)
    expect(worstCaseMs).toBeLessThanOrEqual(180000)
    const last = i === missions.length - 1, stop = mission.tasks.at(-1) as { positionM: number[] }
    expect(mission.tasks.some(t => t.kind === 'return')).toBe(last)
    // Intermediate missions stop on their last waypoint, where the next one starts from.
    const final = mission.tasks.filter(t => t.kind === 'waypoint').at(-1) as { positionM: number[] }
    expect(stop.positionM).toEqual(last ? [0, 0, 0] : final.positionM)
  }
  // Every lane end is visited, in the planned order, with no duplicate across mission boundaries.
  const visited = waypointsOf(missions).map(p => `${p[0]!.toFixed(6)},${p[1]!.toFixed(6)}`)
  for (const leg of field.legs.filter(l => l.kind === 'lane')) expect(visited).toContain(`${leg.pointsM[1]![0].toFixed(6)},${leg.pointsM[1]![1].toFixed(6)}`)
  for (let i = 1; i < visited.length; i++) expect(visited[i]).not.toBe(visited[i - 1])
  const first = runVehicleSimulation(createGroundProfile('nominal', { mission: missions[0]! }), { scenario: 'nominal', seconds: 180 })
  expect(first.status).toBe('completed')
  const stop = missions[0]!.tasks.at(-1) as { positionM: number[] }
  expect(Math.hypot(first.finalTruthPositionM[0]! - stop.positionM[0]!, first.finalTruthPositionM[1]! - stop.positionM[1]!)).toBeLessThan(0.25)
}, 120000)

test('a chain of site missions runs end to end, each starting where the previous one stopped', () => {
  const site = planSiteCoverage({ boundaryM: [[2, -6], [12, -6], [12, 6], [2, 6]], swathM: 1.2, headlandM: 1, clearanceM: 0.3 })
  const missions = siteCoverageMissions(site, { idPrefix: 'site-chain' })
  expect(missions.length).toBeGreaterThan(1)
  let startM: [number, number] | undefined
  for (const mission of missions) {
    const run = runVehicleSimulation(createGroundProfile('nominal', { mission, ...(startM ? { startM } : {}) }), { scenario: 'nominal', seconds: 180 })
    expect(run.status).toBe('completed')
    expect(run.board.actuators).toEqual([0, 0, 0, 1])
    const stop = mission.tasks.at(-1) as { positionM: number[] }
    expect(Math.hypot(run.finalTruthPositionM[0]! - stop.positionM[0]!, run.finalTruthPositionM[1]! - stop.positionM[1]!)).toBeLessThan(0.25)
    startM = [run.finalTruthPositionM[0]!, run.finalTruthPositionM[1]!]
  }
  expect(() => createGroundProfile('nominal', { startM: [1, 1] })).toThrow('needs a replacement mission')
  expect(() => createGroundProfile('nominal', { mission: missions[0]!, startM: [500, 0] })).toThrow('inside its fence')
}, 240000)

test('straight legs through a keep-out, unbounded returns and invalid options are refused', () => {
  const behind: SitePoint[][] = [[[-1, -0.5], [0.5, -0.5], [0.5, 0.5], [-1, 0.5]].map(([n, e]) => [n! + 0.9, e! - 1.6] as SitePoint)]
  expect(() => siteCoverageMissions(lShape, { idPrefix: 'site-l', keepOutM: behind, clearanceM: 0.2 })).toThrow('crosses a keep-out')
  const far = planSiteCoverage({ boundaryM: [[60, -2], [66, -2], [66, 2], [60, 2]], swathM: 0.8, headlandM: 0.4, clearanceM: 0.2 })
  expect(() => siteCoverageMissions(far, { idPrefix: 'site-far' })).toThrow('exceeds the mission time limit')
  expect(() => siteCoverageMissions(lShape, { idPrefix: 'Site' })).toThrow('Invalid site missions')
  expect(() => createGroundProfile('nominal', { chassis: 'ackermann', mission: siteCoverageMissions(lShape, { idPrefix: 'site-l' })[0]! })).toThrow('differential chassis')
})
