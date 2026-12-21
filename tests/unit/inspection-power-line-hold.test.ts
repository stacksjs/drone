import { describe, expect, test } from 'bun:test'
import type { PowerLineInspectionConfig } from '../../resources/functions/drone/inspection/power-line'
import { simulateMultirotor } from '../../resources/functions/drone/controls/simulation'
import { planPowerLineInspection } from '../../resources/functions/drone/inspection/power-line'
import { checkPowerLineStationHold } from '../../resources/functions/drone/inspection/power-line-hold'
import { powerLineSpan } from '../fixtures/inspection/power-line'

const wind = (speedMps: number): Pick<PowerLineInspectionConfig, 'wind'> => ({ wind: { speedMps, airDensityKgM3: 1.225, dragCoefficient: 1 } })

describe('declared wind in the multirotor simulation', () => {
  test('builds over 3 s, swings within the declared gust and is refused with the wind scenario', () => {
    expect(() => simulateMultirotor({ scenario: 'wind', seconds: 10, wind: { meanMps: [0, 5, 0], gustMps: 1, fromMs: 2000 } })).toThrow(RangeError)
    expect(() => simulateMultirotor({ scenario: 'hover', seconds: 10, wind: { meanMps: [0, 21, 0], gustMps: 1, fromMs: 2000 } })).toThrow(RangeError)
    expect(() => simulateMultirotor({ scenario: 'hover', seconds: 10, wind: { meanMps: [0, 5, 0], gustMps: 1, fromMs: 100 } })).toThrow(RangeError)
    const calm = simulateMultirotor({ scenario: 'hover', seconds: 10 })
    const declared = simulateMultirotor({ scenario: 'hover', seconds: 10, wind: { meanMps: [0, 0, 0], gustMps: 0, fromMs: 2000 } })
    // Zero declared wind is the calm run exactly.
    expect(declared.trace).toEqual(calm.trace)
    expect(declared.wind).toEqual({ meanMps: [0, 0, 0], gustMps: 0, fromMs: 2000 })
  })
})

describe('power-line station hold', () => {
  test('holds within the position bound in a 5 m/s design wind', () => {
    const plan = planPowerLineInspection(powerLineSpan(wind(5)))
    const check = checkPowerLineStationHold(plan)
    // The station is east of a north-running line, so the wind pushes west, toward the conductors.
    expect(check.towardLineNed[0]).toBeCloseTo(0, 12)
    expect(check.towardLineNed[1]).toBeCloseTo(-1, 12)
    expect(check.onsetExcursionM).toBeGreaterThan(0.3)
    expect(check.onsetExcursionM).toBeLessThan(plan.config.clearance.positionBoundM)
    expect(check.settledExcursionM).toBeLessThan(check.onsetExcursionM)
    expect(check).toMatchObject({ holds: true, reasons: [], inhibitedAtMs: null })
    expect(check.spareClearanceM).toBeCloseTo(plan.minimumConductorClearanceM - plan.requiredConductorClearanceM, 12)
  })

  test('exceeds the declared 1 m bound in the fixture\'s 10 m/s wind, and takes the excess off the clearance', () => {
    const plan = planPowerLineInspection(powerLineSpan())
    const check = checkPowerLineStationHold(plan)
    expect(plan.feasible).toBe(true)
    expect(check.reasons).toEqual(['position-bound-exceeded'])
    expect(check.holds).toBe(false)
    expect(check.onsetExcursionM).toBeGreaterThan(1.5)
    expect(check.settledExcursionM).toBeGreaterThan(1)
    const worst = Math.max(check.onsetExcursionM, check.settledExcursionM)
    expect(check.spareClearanceM).toBeCloseTo(plan.minimumConductorClearanceM - plan.requiredConductorClearanceM - (worst - 1), 12)
    expect(check.spareClearanceM).toBeGreaterThan(0)
    // Without gusts the same wind is gentler, and still over the bound while it builds.
    const steady = checkPowerLineStationHold(plan, { gustFraction: 0 })
    expect(steady.onsetExcursionM).toBeLessThan(check.onsetExcursionM)
    expect(steady.onsetExcursionM).toBeGreaterThan(1)
  })

  test('cannot hold a 12 m/s wind at all', () => {
    const check = checkPowerLineStationHold(planPowerLineInspection(powerLineSpan(wind(12))))
    expect(check.reasons).toEqual(['position-bound-exceeded', 'cannot-hold-wind'])
    expect(check.finalExcursionM).toBeGreaterThan(10)
    expect(check.spareClearanceM).toBeLessThan(0)
  })

  test('gives the same excursion for a span turned through 90 degrees', () => {
    const north = checkPowerLineStationHold(planPowerLineInspection(powerLineSpan(wind(8))))
    const towers = powerLineSpan().towers
    const east = planPowerLineInspection(powerLineSpan({ ...wind(8), towers: [{ ...towers[0], baseM: [0, 0, 0] }, { ...towers[1], baseM: [0, 250, -5] }], launchM: [-30, 125, 0] }))
    const turned = checkPowerLineStationHold(east)
    // The line runs east, the station sits south of it, and the wind now pushes north.
    expect(turned.towardLineNed[0]).toBeCloseTo(1, 12)
    expect(turned.towardLineNed[1]).toBeCloseTo(0, 12)
    expect(Math.abs(turned.onsetExcursionM - north.onsetExcursionM)).toBeLessThan(0.05)
    expect(Math.abs(turned.settledExcursionM - north.settledExcursionM)).toBeLessThan(0.05)
  })

  test('a GNSS outage inhibits the controller instead of holding', () => {
    const check = checkPowerLineStationHold(planPowerLineInspection(powerLineSpan(wind(5))), { gnssOutageMs: 3000 })
    expect(check.reasons).toEqual(['gnss-outage-inhibits'])
    expect(check.inhibitReason).toBe('stale-control-observation')
    expect(check.inhibitedAtMs).toBeGreaterThan(20000)
    expect(check.inhibitedAtMs).toBeLessThan(21500)
    expect(() => checkPowerLineStationHold(planPowerLineInspection(powerLineSpan()), { gnssOutageMs: 30000 })).toThrow(RangeError)
  })
})
