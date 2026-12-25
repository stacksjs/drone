import { describe, expect, test } from 'bun:test'
import { conductorBlowoutRad, planPowerLineInspection, powerLineCatenary, powerLineStandOffWindow } from '../../resources/functions/drone/inspection/power-line'
import { powerLineSpan } from '../fixtures/inspection/power-line'

const breeze = (speedMps: number) => ({ speedMps, airDensityKgM3: 1.225, dragCoefficient: 1 })

describe('power-line span inspection', () => {
  test('conductors hang as catenaries through both attachments and swing with the wind load', () => {
    // Level 250 m span at a = 25000 / 15: the exact sag and the parabolic w L^2 / 8 H agree closely.
    const level = powerLineCatenary(250, 20, 20, 25000 / 15)
    expect(level.maximumSagM).toBeCloseTo(level.parameterM * (Math.cosh(125 / level.parameterM) - 1), 6)
    expect(Math.abs(level.maximumSagM - 15 * 250 ** 2 / (8 * 25000))).toBeLessThan(0.01)
    expect(level.lowestAlongM).toBeCloseTo(125, 9)
    // Inclined: through both ends, with zero slope at the reported lowest point.
    const inclined = powerLineCatenary(250, 20, 25, 25000 / 15)
    expect(inclined.heightAt(0)).toBeCloseTo(20, 9)
    expect(inclined.heightAt(250)).toBeCloseTo(25, 9)
    expect(inclined.lowestAlongM).toBeLessThan(125)
    const slope = (inclined.heightAt(inclined.lowestAlongM + 1e-4) - inclined.heightAt(inclined.lowestAlongM - 1e-4)) / 2e-4
    expect(Math.abs(slope)).toBeLessThan(1e-6)
    // Blowout is the angle of wind load (0.5 rho V^2 Cd D per metre) to weight per metre.
    expect(Math.tan(conductorBlowoutRad({ diameterM: 0.028, unitWeightNpm: 15 }, breeze(20)))).toBeCloseTo(0.5 * 1.225 * 400 * 0.028 / 15, 12)
    expect(conductorBlowoutRad({ diameterM: 0.028, unitWeightNpm: 15 }, breeze(0))).toBe(0)
  })

  test('in still air the stations follow the sag at the stand-off and that is the nearest approach', () => {
    const plan = planPowerLineInspection(powerLineSpan())
    expect(plan.feasible).toBe(true)
    expect(plan.spanM).toBeCloseTo(Math.hypot(250, 0), 9)
    // Right of a northward span is east, beyond phase 3 at +4 m.
    for (const s of plan.stations) {
      expect(s.positionM[1]).toBeCloseTo(13, 9)
      expect(s.conductorRangeM).toBeCloseTo(9, 9)
      expect(s.gsdM).toBeCloseTo(9 / 4000, 12)
    }
    // Under a hanging conductor the chord between stations is above it, so nothing is nearer than 9 m minus conductor radius.
    const still = planPowerLineInspection(powerLineSpan({ wind: breeze(0) }))
    expect(still.minimumConductorClearanceM).toBeCloseTo(9 - 0.028 / 2, 3)
    expect(still.requiredConductorClearanceM).toBeCloseTo(3 + 0.5 + 1 + 3 * 0.5 + 9 / 6, 12)
  })

  test('the reported clearance matches an independent brute-force search of the swung conductor', () => {
    const config = powerLineSpan({ wind: breeze(20), standOffM: 8 })
    const plan = planPowerLineInspection(config)
    // Phase 3 only, over the station legs. Every route sample against conductor points on a 0.1 m
    // grid along the span and swing angles on a 0.5 degree grid.
    const k = config.conductors[2]!, curve = powerLineCatenary(250, 20, 25, 25000 / 15)
    const phi = Math.atan(0.5 * 1.225 * 400 * 0.028 / 15)
    let brute = Infinity
    const legs = plan.routeM.slice(2, -2)
    for (let i = 1; i < legs.length; i++) {
      const [p0, p1] = [legs[i - 1]!, legs[i]!]
      for (let s = 0; s <= 1; s += 0.01) {
        const n = p0[0] + (p1[0] - p0[0]) * s, e = p0[1] + (p1[1] - p0[1]) * s, up = -(p0[2] + (p1[2] - p0[2]) * s)
        for (let x = Math.max(0, n - 6); x <= Math.min(250, n + 6); x += 0.1) {
          const chord = 20 + 5 * x / 250, sag = chord - curve.heightAt(x)
          for (let th = -phi; th <= phi + 1e-9; th += Math.PI / 360)
            brute = Math.min(brute, Math.hypot(n - x, e - (k.lateralM + sag * Math.sin(th)), up - (chord - sag * Math.cos(th))))
        }
      }
    }
    expect(plan.minimumConductorClearanceM).toBeLessThanOrEqual(brute - k.diameterM / 2 + 1e-9)
    expect((brute - k.diameterM / 2) - plan.minimumConductorClearanceM).toBeLessThan(0.03)
    // The swing brings the conductor toward the route: less than the 8 m stand-off, by about sag sin(phi).
    expect(8 - plan.minimumConductorClearanceM).toBeGreaterThan(0.9 * plan.sagM['phase-3']! * Math.sin(phi) - 0.2)
  }, 120000)

  test('the stand-off window grows with wind and closes when GSD cannot be met beyond the clearance', () => {
    const windy = powerLineSpan({ wind: breeze(20) })
    const window = powerLineStandOffWindow(windy)
    expect(window.feasible).toBe(true)
    expect(planPowerLineInspection({ ...windy, standOffM: window.minimumStandOffM! }).feasible).toBe(true)
    expect(planPowerLineInspection({ ...windy, standOffM: window.minimumStandOffM! - 0.02 }).reasons).toContain('conductor-clearance')
    expect(window.minimumStandOffM!).toBeGreaterThan(powerLineStandOffWindow(powerLineSpan({ wind: breeze(0) })).minimumStandOffM! + 1.5)
    // GSD limit: range over 4000 px within 3 mm, so at most 12 m from the nearest conductor.
    expect(window.maximumStandOffM!).toBeCloseTo(12, 2)
    // A 2 mm GSD limit allows only 8 m, inside the 20 m/s clearance: no stand-off works.
    expect(powerLineStandOffWindow({ ...windy, camera: { focalPx: 4000, maxGsdM: 0.002 } }).feasible).toBe(false)
  }, 240000)

  test('a launch on the far side crosses the span and is refused, as are inconsistent lines', () => {
    expect(planPowerLineInspection(powerLineSpan({ launchM: [125, -30, 0] })).reasons).toContain('conductor-clearance')
    expect(planPowerLineInspection(powerLineSpan({ stationFractions: [0.06], standOffM: 0, heightOffsetM: 3 })).reasons).toContain('conductor-clearance')
    expect(() => planPowerLineInspection(powerLineSpan({ stationFractions: [0.5, 0.4] }))).toThrow('stations must advance')
    expect(() => planPowerLineInspection(powerLineSpan({ side: 'up' as never }))).toThrow('side')
    const tall = powerLineSpan()
    tall.conductors[0]!.attachmentHeightM = 30
    expect(() => planPowerLineInspection(tall)).toThrow('attachment above tower')
    expect(() => planPowerLineInspection(powerLineSpan({ towers: [powerLineSpan().towers[0], { ...powerLineSpan().towers[0], id: 'tower-b' }] }))).toThrow('span length')
  })
})
