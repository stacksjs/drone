import { describe, expect, test } from 'bun:test'
import { airAerodynamics, airSinkPolarMps, airSoaringConfig, airThermalUpdraftMps, createAirPlant, createThermalCentring } from '../../resources/functions/drone/vehicles/air'
import { runSoaringPause, thermalOnLoop } from '../fixtures/air/soaring'

describe('thermal soaring', () => {
  test('the sink polar is the trainer’s own steady glide and the thermal is a Gaussian updraft', () => {
    for (const speed of [9, 10.5, 13]) {
      // At the angle of attack that carries the weight, the airframe's own drag-to-lift ratio sets the
      // sink. (The polar takes lift as the whole weight, not weight times cos of the glide angle.)
      const lift = 2 * 2 * 9.80665 / (1.225 * speed ** 2 * 0.8), alpha = (lift - 0.25) / 4.8
      const aero = airAerodynamics([speed * Math.cos(alpha), 0, speed * Math.sin(alpha)], [0, 0, 0], [0, 0, 0, 0, 0])
      expect(aero.liftCoefficient).toBeCloseTo(lift, 12)
      expect(airSinkPolarMps(speed, 0)).toBeCloseTo(speed * aero.dragCoefficient / aero.liftCoefficient, 12)
    }
    expect(airSinkPolarMps(10.5, 0.5)).toBeGreaterThan(airSinkPolarMps(10.5, 0))
    const thermal = { centerM: [100, 50] as [number, number], coreMps: 2.5, radiusM: 40 }
    expect(airThermalUpdraftMps([thermal], [100, 50, -10])).toBeCloseTo(2.5, 12)
    expect(airThermalUpdraftMps([thermal], [140, 50, -10])).toBeCloseTo(2.5 / Math.E, 12)
    expect(() => createAirPlant({}, { thermals: [{ ...thermal, radiusM: 1 }] })).toThrow('Invalid air thermal')
  })

  test('centring enters after the lift peak, moves toward stronger lift and stops at the floor or ceiling', () => {
    const core = [30, 0], lift = (x: number, y: number) => 2.5 * Math.exp(-((x - core[0]!) ** 2 + (y - core[1]!) ** 2) / 1600) - 1.3
    const centring = createThermalCentring()
    let state = centring.step({ atS: 0, positionM: [-60, 0], heightM: 20, floorHeightM: 10, steady: true, liftMps: lift(-60, 0) })
    // Straight through the core: no entry while lift is still rising.
    let entered: [number, number] | null = null
    for (let i = 1; i <= 120 && !entered; i++) {
      const x = -60 + i
      state = centring.step({ atS: i * 0.1, positionM: [x, 0], heightM: 20, floorHeightM: 10, steady: true, liftMps: lift(x, 0) })
      if (state.mode === 'climb') entered = state.centreM
      else expect(x <= core[0]! || state.mode === 'search').toBe(true)
    }
    expect(entered).not.toBeNull()
    // The circle starts on the strongest lift flown, less the estimate's lag (13 m at 10 m/s here).
    expect(Math.abs(entered![0] - core[0]!)).toBeLessThan(15)
    // Circle 25 m off the core: the centre walks toward it.
    const c = centring, start = state.centreM!
    let t = 12, centre = start
    const offset: [number, number] = [core[0]! + 25, 0]
    for (let k = 0; k < 600; k++) {
      t += 0.1
      const angle = k * 0.1 * 10.5 / 24, x = offset[0] + 24 * Math.cos(angle), y = offset[1] + 24 * Math.sin(angle)
      const next = c.step({ atS: t, positionM: [x, y], heightM: 20, floorHeightM: 10, steady: true, liftMps: lift(x, y) + 1.3 })
      if (next.centreM) centre = next.centreM
    }
    expect(Math.hypot(centre[0] - core[0]!, centre[1] - core[1]!)).toBeLessThan(Math.hypot(offset[0] - core[0]!, offset[1] - core[1]!))
    expect(c.step({ atS: t + 0.1, positionM: [30, 0], heightM: 9, floorHeightM: 10, steady: true, liftMps: 2 })).toMatchObject({ mode: 'search', reason: 'height-floor' })
    const high = createThermalCentring()
    for (let i = 0; i < 60; i++) high.step({ atS: i * 0.1, positionM: [i, 0], heightM: 65, floorHeightM: 10, steady: true, liftMps: i < 30 ? i / 10 : 6 - i / 10 })
    expect(high.step({ atS: 6.1, positionM: [61, 0], heightM: 75, floorHeightM: 10, steady: true, liftMps: 3 }).mode).toBe('search')
    expect(() => high.step({ atS: 1, positionM: [0, 0], heightM: 1, floorHeightM: 0, steady: true, liftMps: 0 })).toThrow('Invalid thermal centring input')
  })

  test('soaring a thermal on the loiter climbs on half the energy, and without lift changes nothing', () => {
    const thermals = thermalOnLoop({ coreMps: 2.5 })
    const powered = runSoaringPause(thermals, false), soaring = runSoaringPause(thermals, true)
    expect(soaring.endHeightM).toBeGreaterThan(powered.endHeightM + 8)
    expect(soaring.energyWh).toBeLessThan(0.6 * powered.energyWh)
    expect(soaring.throttleClosedShare).toBeGreaterThan(0.5)
    expect(soaring.minimumHeightM).toBeGreaterThan(soaring.startHeightM - airSoaringConfig.floorDropM - 1)
    // With no thermal the soaring controller never leaves the powered loiter.
    expect(runSoaringPause([], true).paths).toEqual(runSoaringPause([], false).paths)
    // Weak lift that cannot be climbed in falls back to the powered loiter above the floor.
    const weak = runSoaringPause(thermalOnLoop({ coreMps: 1.2 }), true)
    expect(weak.minimumHeightM).toBeGreaterThan(weak.startHeightM - airSoaringConfig.floorDropM - 1)
  }, 600000)
})
