import { expect, test } from 'bun:test'
import { createSurfaceProfile, harbourShoalBed, reduceSurfaceSurvey, surfaceControlEnvelope, surfaceHullMotion, surfaceSeaStates, surfaceWaterLevelAboveDatumM } from '../../resources/functions/drone/vehicles/surface/index'
import { createSurfacePlant } from '../../resources/functions/drone/vehicles/surface/plant'
import type { SurfaceSeaState } from '../../resources/functions/drone/vehicles/surface/plant'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'
import { runMissionWorkspace } from '../../resources/functions/drone/vehicles/workspace'

const calmWater = { currentMps: [0, 0, 0] as [number, number, number], windMps: [0, 0, 0] as [number, number, number] }
function drift(sea: SurfaceSeaState, seconds = 20) {
  const plant = createSurfacePlant({ sea })
  let roll = 0, pitch = 0, heave = 0, capsized = false
  for (let i = 0; i < seconds * 250; i++) {
    const state = plant.step([0, 0, 0], 0.004, calmWater)
    if (i < 1500) continue
    roll = Math.max(roll, Math.abs(Number(state.details.rollRad))); pitch = Math.max(pitch, Math.abs(Number(state.details.pitchRad)))
    heave = Math.max(heave, Math.abs(state.positionM[2])); capsized ||= state.details.capsized === true
  }
  return { roll, pitch, heave, capsized }
}

test('a calm plant keeps the retained planar state, and a declared deep bed changes no horizontal motion', () => {
  const calm = createSurfacePlant(), bedOnly = createSurfacePlant({ bed: () => 5 })
  for (let i = 0; i < 500; i++) { calm.step([0.4, 0.1, 0.2], 0.004, calmWater); bedOnly.step([0.4, 0.1, 0.2], 0.004, calmWater) }
  const a = calm.snapshot(), b = bedOnly.snapshot()
  expect(Object.keys(a.details)).toEqual(['surgeMps', 'swayMps'])
  expect(b.positionM).toEqual(a.positionM)
  expect(b.quaternionWxyz).toEqual(a.quaternionWxyz)
  expect(b.details.underKeelM).toBeCloseTo(5 + surfaceWaterLevelAboveDatumM - surfaceHullMotion.keelDraftM, 12)
  expect(() => createSurfacePlant({ sea: { id: 'storm', components: [{ amplitudeM: 2, periodS: 6, headingRad: 0, phaseRad: 0 }] } })).toThrow('Invalid surface sea state')
})

test('the hull rolls, pitches and heaves with declared seas, and a steep beam sea capsizes it', () => {
  const chop = drift(surfaceSeaStates['short-chop-v1'])
  expect(chop.roll).toBeGreaterThan(0.02)
  expect(chop.roll).toBeLessThan(0.06)
  expect(chop.pitch).toBeLessThan(0.06)
  expect(chop.heave).toBeLessThan(0.08)
  // Near roll resonance the beam sea passes the control envelope but stays upright while drifting.
  const beam = drift(surfaceSeaStates['beam-sea-v1'])
  expect(beam.roll).toBeGreaterThan(surfaceControlEnvelope.maxRollRad)
  expect(beam.capsized).toBe(false)
  const steep = drift({ id: 'steep-beam', components: [{ amplitudeM: 0.25, periodS: 1.8, headingRad: Math.PI / 2, phaseRad: 0 }] })
  expect(steep.capsized).toBe(true)
}, 60000)

test('driving onto the shoal grounds the hull and holds it', () => {
  const plant = createSurfacePlant({ bed: harbourShoalBed })
  let state = plant.snapshot()
  for (let i = 0; i < 5000 && state.details.grounded !== true; i++) state = plant.step([0.6, 0, 0], 0.004, calmWater)
  expect(state.details.grounded).toBe(true)
  expect(Number(state.details.underKeelM)).toBeLessThanOrEqual(0)
  const held = plant.step([1, 0, 0], 0.004, calmWater)
  expect(held.positionM[0]).toBe(state.positionM[0])
  expect(Math.hypot(...held.velocityMps)).toBe(0)
})

test('the mission completes in chop and aborts with neutral output in a beam sea and over the shoal', () => {
  const waves = runVehicleSimulation(createSurfaceProfile('waves'), { scenario: 'waves', seconds: 120 })
  expect(waves.status).toBe('completed')
  for (const [scenario, fault] of [['beam-sea', 'surface-attitude-envelope'], ['shoal', 'surface-under-keel-clearance']] as const) {
    const run = runVehicleSimulation(createSurfaceProfile(scenario), { scenario, seconds: 120 })
    expect(run.status).toBe('blocked')
    expect(run.fault).toBe(fault)
    expect(run.path.at(-1)!.actuators).toEqual([0, 0, 0])
  }
  // The abort leaves water under the keel: the truth position is short of where the shoal meets it.
  const shoal = runVehicleSimulation(createSurfaceProfile('shoal'), { scenario: 'shoal', seconds: 120 })
  const north = shoal.finalTruthPositionM[0]!
  expect(harbourShoalBed(north, 0) + surfaceWaterLevelAboveDatumM - surfaceHullMotion.keelDraftM).toBeGreaterThan(0.3)
}, 240000)

test('a survey in chop skips and counts tilted pings, and keeps heave as uncompensated depth error', () => {
  const run = runVehicleSimulation(createSurfaceProfile('waves'), { scenario: 'waves', seconds: 120 })
  const budget = { positionSigmaM: 0.05, timeSigmaMs: 2, attitudeSigmaRad: 0.001 }
  expect(() => reduceSurfaceSurvey(run.path, budget)).toThrow('Unqualified surface sounding')
  const survey = reduceSurfaceSurvey(run.path, budget, { tiltedPings: 'skip' })
  expect(survey.skippedPings!.beyondTiltEnvelope).toBeGreaterThan(50)
  expect(survey.soundings.length).toBeGreaterThan(500)
  const errors = survey.soundings.map(s => Math.abs(s.depthBelowDatumM - (5 + 0.02 * s.positionM[0] + 0.01 * s.positionM[1])))
  expect(Math.max(...errors)).toBeGreaterThan(0.02)
  expect(Math.max(...errors)).toBeLessThan(0.1)
  expect(() => reduceSurfaceSurvey(run.path, budget, { tiltedPings: 'ignore' as never })).toThrow('Invalid tilted ping policy')
}, 120000)

test('the mission workspace runs sea scenarios and reports skipped tilted pings', () => {
  const waves = runMissionWorkspace('surface', 'waves')
  expect(waves.status).toBe('completed')
  expect(waves.survey!.skippedTiltedPings).toBeGreaterThan(50)
  expect(runMissionWorkspace('surface', 'nominal').survey).not.toHaveProperty('skippedTiltedPings')
  expect(runMissionWorkspace('surface', 'beam-sea').fault).toBe('surface-attitude-envelope')
}, 240000)

test('declared estimated heave removes most of the chop depth error and widens vertical uncertainty', () => {
  const run = runVehicleSimulation(createSurfaceProfile('waves'), { scenario: 'waves', seconds: 120 })
  const budget = { positionSigmaM: 0.05, timeSigmaMs: 2, attitudeSigmaRad: 0.001 }
  const error = (survey: ReturnType<typeof reduceSurfaceSurvey>) => Math.max(...survey.soundings.map(s => Math.abs(s.depthBelowDatumM - (5 + 0.02 * s.positionM[0] + 0.01 * s.positionM[1]))))
  const raw = reduceSurfaceSurvey(run.path, budget, { tiltedPings: 'skip' })
  const compensated = reduceSurfaceSurvey(run.path, budget, { tiltedPings: 'skip', heave: { source: 'estimated-position', sigmaM: 0.02 } })
  expect(error(raw)).toBeGreaterThan(0.05)
  expect(error(compensated)).toBeLessThan(0.2 * error(raw))
  expect(compensated.soundings[0]!.pose.heave).toEqual({ downM: compensated.soundings[0]!.pose.positionM[2], sigmaM: 0.02, source: 'estimated-position' })
  expect(Math.min(...compensated.soundings.map(s => s.verticalSigmaM))).toBeGreaterThanOrEqual(0.02)
  expect(() => reduceSurfaceSurvey(run.path, budget, { tiltedPings: 'skip', heave: { source: 'estimated-position', sigmaM: -1 } })).toThrow('Invalid heave compensation')
}, 120000)
