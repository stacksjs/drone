import { describe, expect, test } from 'bun:test'
import { createChargeDomain } from '../../resources/functions/drone/navigation/charge'
import { planSiteCoverage } from '../../resources/functions/drone/vehicles/ground/site-coverage'
import { createVehicleReplayGuard } from '../../resources/functions/drone/vehicles/replay'
import { allocateVtolLift } from '../../resources/functions/drone/vehicles/vtol/allocation'

describe('Wave 7 Chunk 6 vehicle controllers, allocation, coverage and charge hardening', () => {
  test('createVehicleReplayGuard catches in-place mutation of previously accepted measurement', () => {
    const guard = createVehicleReplayGuard('subsea-sensor-replay')
    const packet = {
      version: 1 as const,
      evidence: 'modeled-vehicle-sensors' as const,
      vehicle: 'subsea' as const,
      sequence: 1,
      reference: '1:0,0,0,0,0',
      capturedAtMs: 100,
      receivedAtMs: 140,
      values: { pressurePa: 101325 },
    }
    guard.check(packet)
    packet.values.pressurePa = 150000
    expect(() => guard.check(packet)).toThrow('subsea-sensor-replay')
  })

  test('allocateVtolLift is continuous across tiny positive thrust near zero collective without lifting off at zero', () => {
    const atZero = allocateVtolLift({ thrustN: 0, torqueNm: [0.4, 0, 0] })
    const nearZero = allocateVtolLift({ thrustN: 0.004, torqueNm: [0.4, 0, 0] })
    expect(atZero.rotorsN).toEqual([0, 0, 0, 0])
    expect(Math.abs(atZero.achieved.thrustN - nearZero.achieved.thrustN)).toBeLessThan(0.01)
    expect(Math.abs(atZero.achieved.torqueNm[0] - nearZero.achieved.torqueNm[0])).toBeLessThan(0.01)
  })

  test('planSiteCoverage computes exact workableAreaM2 with overlapping and outside keep-outs', () => {
    const boundary: [number, number][] = [[0, 0], [20, 0], [20, 20], [0, 20]]
    const keepOutA: [number, number][] = [[5, 5], [10, 5], [10, 10], [5, 10]] // 25 m2
    const keepOutOverlap: [number, number][] = [[8, 8], [13, 8], [13, 13], [8, 13]] // 25 m2, 4 m2 overlap -> union = 46 m2
    const keepOutOutside: [number, number][] = [[25, 25], [30, 25], [30, 30], [25, 30]] // 0 m2 inside boundary
    const plan = planSiteCoverage({ boundaryM: boundary, keepOutM: [keepOutA, keepOutOverlap, keepOutOutside], swathM: 1, headlandM: 1, clearanceM: 0.2 })
    expect(plan.workableAreaM2).toBeCloseTo(400 - 46, 6)
  })

  test('createChargeDomain validates remainingWh input and does not burn episode capacity on denials', () => {
    const domain = createChargeDomain('nominal')
    expect(() => domain.remainingWh(Number.NaN)).toThrow(RangeError)
    expect(() => domain.remainingWh(-1)).toThrow(RangeError)
    expect(domain.remainingWh(0)).toBe(20)
    const d1 = domain.request({ id: 'deny-1', occurrenceId: 'first', issuedAtMs: 100, decision: 'deny' }, 100, true, false)
    const d2 = domain.request({ id: 'deny-2', occurrenceId: 'first', issuedAtMs: 200, decision: 'deny' }, 200, true, false)
    const d3 = domain.request({ id: 'deny-3', occurrenceId: 'first', issuedAtMs: 300, decision: 'deny' }, 300, true, false)
    expect([d1.reason, d2.reason, d3.reason]).toEqual(['charge-operator-denied', 'charge-operator-denied', 'charge-operator-denied'])
  })
})
