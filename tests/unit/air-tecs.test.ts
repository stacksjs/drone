import { expect, test } from 'bun:test'
import { createAirController, createAirProfile, createTecs, tecsConfig } from '../../resources/functions/drone/vehicles/air'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'

const level = { dtS: 0.02, heightM: 20, climbRateMps: 0, airspeedMps: 13, climbDemandMps: 0, airspeedDemandMps: 13, minimumAirspeedMps: 8, gravityMps2: 9.80665, trimPitchRad: 0.05 }

test('total energy rate drives throttle and energy balance rate drives pitch', () => {
  const trimmed = createTecs().step(level)
  expect(trimmed.throttle).toBeCloseTo(tecsConfig.cruiseThrottle, 9)
  expect(trimmed.pitchRad).toBeCloseTo(0.05, 9)
  expect(trimmed.speedWeight).toBe(1)
  // A climb at constant speed needs both more total energy and a nose-up flight path.
  const climb = createTecs().step({ ...level, climbDemandMps: 1 })
  expect(climb.throttle).toBeGreaterThan(trimmed.throttle)
  expect(climb.pitchRad).toBeGreaterThan(trimmed.pitchRad)
  // A speed deficit at constant height adds throttle, and pitch briefly trades height toward speed.
  const faster = createTecs().step({ ...level, airspeedDemandMps: 15 })
  expect(faster.throttle).toBeGreaterThan(trimmed.throttle)
  expect(faster.pitchRad).toBeLessThan(trimmed.pitchRad)
  // Limits bound the demands, not the caller's guidance.
  expect(createTecs().step({ ...level, climbDemandMps: 50 }).throttle).toBe(createTecs().step({ ...level, climbDemandMps: tecsConfig.maxClimbMps }).throttle)
  expect(() => createTecs().step({ ...level, dtS: 0 })).toThrow('Invalid TECS input')
  expect(() => createTecs().step({ ...level, airspeedMps: Number.NaN })).toThrow('Invalid TECS input')
})

test('underspeed gives pitch entirely to airspeed, refuses climb and takes full throttle', () => {
  const slow = createTecs().step({ ...level, airspeedMps: 8.5, climbDemandMps: 1.5 })
  expect(slow.underspeed).toBe(true)
  expect(slow.speedWeight).toBeCloseTo(1.75, 9)
  expect(slow.throttle).toBe(1)
  const recovering = createTecs().step({ ...level, airspeedMps: 8.5, climbDemandMps: 0 })
  // A climb demand cannot raise pitch above what holding height would ask for in underspeed.
  expect(slow.pitchRad).toBeCloseTo(recovering.pitchRad, 9)
  const atFloor = createTecs().step({ ...level, airspeedMps: 8, climbDemandMps: 0 })
  expect(atFloor.speedWeight).toBe(2)
  expect(createTecs().step({ ...level, airspeedMps: 10 }).underspeed).toBe(false)
})

test('the recorded energy feedback stays the default and an unknown energy control is refused', () => {
  expect(() => createAirController({ energyControl: 'fastest' as never })).toThrow('Unknown fixed-wing energy control')
  expect(() => createAirProfile('nominal', { energyControl: 'fastest' as never }).createSession().createController()).toThrow('Unknown fixed-wing energy control')
})

test('TECS holds airspeed through the survey climb where the recorded feedback overflies its target', () => {
  const survey = (report: ReturnType<typeof runVehicleSimulation>) => report.path.filter(row => row.mission.taskId === 'survey' && row.measurement)
  for (const scenario of ['nominal', 'crosswind']) {
    const report = runVehicleSimulation(createAirProfile(scenario, { energyControl: 'tecs-v1' }), { scenario, seconds: 120 })
    expect(report.status).toBe('completed')
    expect(report.finalTruthPositionM[2]).toBe(0)
    expect(Math.abs(report.finalTruthPositionM[0] - 650)).toBeLessThan(10)
    const rows = survey(report), speeds = rows.map(row => row.measurement!.values.airspeedMps as number), downs = rows.map(row => row.truthPositionM[2])
    expect(rows.length).toBeGreaterThan(0)
    // The survey leg climbs more than 5 m while airspeed stays within 0.6 m/s of its 13 m/s target.
    expect(Math.max(...downs) - Math.min(...downs)).toBeGreaterThan(5)
    expect(Math.min(...speeds)).toBeGreaterThan(12.4)
    expect(Math.max(...speeds)).toBeLessThan(13.6)
  }
  const recorded = survey(runVehicleSimulation(createAirProfile('nominal'), { scenario: 'nominal', seconds: 120 }))
  expect(recorded.length).toBeGreaterThan(0)
  expect(Math.min(...recorded.map(row => row.measurement!.values.airspeedMps as number))).toBeGreaterThan(14)
}, 240000)

test('TECS trades height for airspeed through a ramped tailwind shear and still lands', () => {
  const profile = createAirProfile('nominal', { energyControl: 'tecs-v1' })
  // A 6 m/s tailwind ramps in over 8 s during the survey and stops at 45 s.
  profile.faults = (_scenario, atMs) => atMs >= 28000 && atMs < 45000 ? { windMps: [6 * Math.min(1, (atMs - 28000) / 8000), 0, 0] } : {}
  const report = runVehicleSimulation(profile, { scenario: 'nominal', seconds: 120 })
  expect(report.status).toBe('completed')
  const speeds = report.path.filter(row => row.atMs >= 28000 && row.atMs < 45000 && row.measurement).map(row => row.measurement!.values.airspeedMps as number)
  expect(speeds.length).toBeGreaterThan(0)
  expect(Math.min(...speeds)).toBeGreaterThan(10)
}, 240000)
