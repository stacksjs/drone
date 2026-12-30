import { describe, expect, test } from 'bun:test'
import { surfaceCompletingScenarios, surfaceScenarios } from '../../resources/functions/drone/vehicles/surface'
import { createSurfacePlant, createSurfaceProfile, surfaceHullDynamics } from '../../resources/functions/drone/vehicles/surface'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'
import type { VehicleProfile } from '../../resources/functions/drone/vehicles/types'

const calm = { currentMps: [0, 0, 0] as [number, number, number], windMps: [0, 0, 0] as [number, number, number] }

describe('surface hull dynamics', () => {
  test('without lag or added mass the hull matches the retained plant', () => {
    expect(() => createSurfacePlant({ hull: { ...surfaceHullDynamics, thrusterTimeConstantS: -1 } })).toThrow('Invalid surface hull dynamics')
    const retained = createSurfacePlant(), neutral = createSurfacePlant({ hull: { thrusterTimeConstantS: 0, addedMassSurgeKg: 0, addedMassSwayKg: 0, addedYawInertiaKgM2: 0 } })
    for (let i = 0; i < 500; i++) {
      const command = [0.6 * Math.sin(i / 40), 0.4 * Math.cos(i / 25), 0.3 * Math.sin(i / 60)]
      const a = retained.step(command, 0.01, calm), b = neutral.step(command, 0.01, calm)
      for (let k = 0; k < 3; k++) expect(b.positionM[k]!).toBeCloseTo(a.positionM[k]!, 9)
      expect(b.quaternionWxyz[3]).toBeCloseTo(a.quaternionWxyz[3], 9)
    }
  })

  test('thrusters lag their command and added mass slows sway more than surge', () => {
    const lagged = createSurfacePlant({ hull: { thrusterTimeConstantS: 0.5, addedMassSurgeKg: 0, addedMassSwayKg: 0, addedYawInertiaKgM2: 0 } })
    // One time constant after a full surge step the applied force has reached 1 - 1/e of it.
    let state = lagged.snapshot()
    for (let i = 0; i < 50; i++) state = lagged.step([1, 0, 0], 0.01, calm)
    const appliedFraction = (state.accelerationMps2[0] * 30 + 30 * state.velocityMps[0]) / 50
    expect(appliedFraction).toBeCloseTo(1 - Math.exp(-1), 2)

    const heavy = createSurfacePlant({ hull: { thrusterTimeConstantS: 0, addedMassSurgeKg: 3, addedMassSwayKg: 24, addedYawInertiaKgM2: 0 } })
    const surge = heavy.step([1, 0, 0], 0.01, calm).accelerationMps2[0]
    const sway = createSurfacePlant({ hull: { thrusterTimeConstantS: 0, addedMassSurgeKg: 3, addedMassSwayKg: 24, addedYawInertiaKgM2: 0 } }).step([0, 1, 0], 0.01, calm).accelerationMps2[1]
    expect(surge).toBeCloseTo(50 / 33, 9)
    expect(sway).toBeCloseTo(50 / 54, 9)
  })

  test('the declared completing scenarios are exactly the ones that complete', () => {
    const completed = surfaceScenarios.filter(scenario => runVehicleSimulation(createSurfaceProfile(scenario), { scenario }).status === 'completed')
    expect(completed.toSorted()).toEqual([...surfaceCompletingScenarios].toSorted())
  })

  test('the hull-dynamics scenario completes and long thruster lag degrades the mission', () => {
    const nominal = runVehicleSimulation(createSurfaceProfile('nominal')), hull = runVehicleSimulation(createSurfaceProfile('hull-dynamics'))
    expect(hull.mission.state).toBe('completed')
    expect(hull.mission.elapsedMs).toBeGreaterThan(nominal.mission.elapsedMs)
    const maxEast = (run: ReturnType<typeof runVehicleSimulation>) => Math.max(...run.path.map(p => p.truthPositionM[1]!))
    const base = createSurfaceProfile('nominal')
    const slow: VehicleProfile = { ...base, createSession() { const session = base.createSession(); return { ...session, createPlant: () => createSurfacePlant({ hull: { ...surfaceHullDynamics, thrusterTimeConstantS: 3 } }) } } }
    const sluggish = runVehicleSimulation(slow)
    expect(sluggish.mission.state).toBe('completed')
    // A 3 s lag overshoots the 2 m east waypoint by more than half a metre and doubles the mission time.
    expect(maxEast(sluggish)).toBeGreaterThan(2.5)
    expect(maxEast(hull)).toBeLessThan(2)
    expect(sluggish.mission.elapsedMs).toBeGreaterThan(2 * nominal.mission.elapsedMs)
  })
})
