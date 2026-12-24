import { describe, expect, test } from 'bun:test'
import type { PowerLineFlight, PowerLineScenario } from '../../resources/functions/drone/inspection/power-line-flight'
import type { PowerLineReviewInput } from '../../resources/functions/drone/inspection/power-line-evidence'
import { createRigidBody } from '../../resources/functions/drone/controls/physics'
import { examplePowerLineFlight, simulatePowerLineFlight } from '../../resources/functions/drone/inspection/power-line-flight'
import { comparePowerLineVisits, createPowerLineReview, locatePowerLinePixel, parsePowerLineRecording, powerLineRecordingJson, validatePowerLineReview } from '../../resources/functions/drone/inspection/power-line-evidence'

const flown = new Map<string, PowerLineFlight>()
function fly(scenario: PowerLineScenario, visitId = 'line-visit-1') {
  const key = `${scenario}:${visitId}`
  if (!flown.has(key)) flown.set(key, simulatePowerLineFlight(examplePowerLineFlight(), { scenario, visitId }))
  return flown.get(key)!
}
const review = (change: Partial<PowerLineReviewInput> = {}): PowerLineReviewInput => ({ id: 'review-1', captureId: 'capture-2', conductorId: 'phase-3', reviewerId: 'test-operator', reviewedAt: '2026-12-23T12:00:00.000Z', decision: 'needs-follow-up', modality: 'thermal', pixel: [115, 95], note: 'Declared by a test, not a human finding', ...change })

describe('power-line flight', () => {
  test('photographs every station, lands and keeps its distance', () => {
    const r = fly('nominal')
    expect(r).toMatchObject({ status: 'completed', reason: 'landed', missingStations: [], boardNeutral: true, approachDistanceKept: true, positionBoundKept: true, physicalFlightEnabled: false, physicalInspectionVerified: false })
    expect(r.captures.map(c => c.stationId)).toEqual(['station-1', 'station-2', 'station-3'])
    expect(r.captures.every(c => c.quality.qualified)).toBe(true)
    expect(r.path.at(-1)!.taskId).toBe('land')
  }, 30000)

  test('measured clearance matches a separate search along the hanging conductors', () => {
    const r = fly('nominal'), { line } = r.config, a = line.horizontalTensionN / 8, sag = (x: number) => a * (Math.cosh((x - 25) / a) - Math.cosh(25 / a))
    // The example line runs along north at east -14, so along-span is north + 25.
    for (const row of r.path.filter((_, i) => i % 10 === 0)) {
      let best = Infinity
      for (const k of line.conductors) for (const side of [-1, 1]) for (let x = 0; x <= 50; x += .01) best = Math.min(best, Math.hypot(row.positionM[0] - (x - 25), row.positionM[1] - (-14 + side * k.lateralM), -row.positionM[2] - (k.attachmentHeightM + sag(x))))
      expect(row.conductorM).toBeCloseTo(best - .01 - line.clearance.bodyRadiusM, 2)
    }
  }, 30000)

  test('wind either way moves the aircraft and still leaves the approach distance', () => {
    const calm = fly('nominal'), toward = fly('wind-toward-line'), away = fly('wind-from-line')
    for (const r of [toward, away]) {
      expect(r).toMatchObject({ status: 'completed', missingStations: [], approachDistanceKept: true, positionBoundKept: true, boardNeutral: true })
      expect(r.maximumRouteErrorM).toBeGreaterThan(calm.maximumRouteErrorM + .3)
    }
    expect(toward.minimumConductorM!).toBeLessThan(calm.minimumConductorM! - .2)
  }, 30000)

  test('reports a broken position bound in a stronger design wind', () => {
    const config = examplePowerLineFlight()
    config.line.wind.speedMps = 6
    const r = simulatePowerLineFlight(config, { scenario: 'wind-toward-line' })
    expect(r.plan.feasible).toBe(true)
    expect(r.maximumRouteErrorM).toBeGreaterThan(config.line.clearance.positionBoundM)
    expect(r).toMatchObject({ status: 'completed', positionBoundKept: false, approachDistanceKept: true })
  }, 30000)

  test('flies through usable navigation errors and an operator pause', () => {
    for (const scenario of ['navigation-degraded', 'pause-resume'] as const) expect(fly(scenario)).toMatchObject({ status: 'completed', missingStations: [], approachDistanceKept: true, boardNeutral: true })
    expect(fly('pause-resume').path.at(-1)!.atMs).toBeGreaterThan(fly('nominal').path.at(-1)!.atMs + 3500)
  }, 30000)

  test('a missing photo diverts to a landing and stays on the list', () => {
    const r = fly('camera-loss')
    expect(r).toMatchObject({ status: 'diverted', reason: 'payload-diversion-landed', missingStations: ['station-2', 'station-3'], boardNeutral: true, approachDistanceKept: true })
    expect(r.path.at(-1)!.taskId).toBe('divert-land')
  }, 30000)

  test('lost position and a pilot takeover end the flight without more photos', () => {
    for (const [scenario, reason] of [['position-loss', 'estimator-loss'], ['rc-override', 'authority-revoked']] as const) expect(fly(scenario)).toMatchObject({ status: 'blocked', reason, missingStations: ['station-3'], boardNeutral: true, approachDistanceKept: true, positionBoundKept: false })
    // Motors stop at about 9 m, so the recording shows the fall rather than a landing.
    expect(Math.abs(fly('position-loss').path.at(-1)!.positionM[2])).toBeLessThan(1)
  }, 30000)

  test('refuses routes it cannot fly', () => {
    const changes: ((c: ReturnType<typeof examplePowerLineFlight>) => void)[] = [
      (c) => { c.line.standOffM = 4 },
      (c) => { c.line.launchM = [1, 0, 0] },
      (c) => { c.line.speedMps = 4 },
      (c) => { c.power.reservePercent = 10 },
      (c) => { c.joints[0]!.conductorId = 'phase-9' },
      (c) => { c.joints[0]!.alongM = 60 },
      (c) => { c.exposureTimeUs = 0 },
    ]
    for (const change of changes) { const c = examplePowerLineFlight(); change(c); expect(() => simulatePowerLineFlight(c)).toThrow(RangeError) }
    expect(() => simulatePowerLineFlight(examplePowerLineFlight(), { scenario: 'other' as PowerLineScenario })).toThrow(RangeError)
  })
})

describe('power-line evidence', () => {
  test('locates the warm joint and keeps the conductor hidden behind it as a candidate', () => {
    const r = fly('nominal'), c = r.captures[1]!, warm = Array.from(c.thermalCentiKelvin).flatMap((n, i) => n === 33315 ? [i % c.width] : [])
    const found = locatePowerLinePixel(r, c.id, [Math.round((Math.min(...warm) + Math.max(...warm)) / 2), 95])
    expect(found.map(f => f.conductorId)).toContain('phase-1')
    expect(Math.abs(found.find(f => f.conductorId === 'phase-3')!.alongM - 25)).toBeLessThan(.05)
    expect(() => locatePowerLinePixel(r, c.id, [115, 10])).toThrow(RangeError)
  }, 30000)

  test('a recording reads back exactly and refuses edits', () => {
    const r = fly('nominal'), text = powerLineRecordingJson(r)
    expect(parsePowerLineRecording(text)).toEqual(r)
    const edits: ((v: any) => void)[] = [
      (v) => { v.captures[0].quality.gsdM = .001 },
      (v) => { v.captures[0].positionM[1] += 3 },
      (v) => { v.captures.pop() },
      (v) => { v.missingStations = ['station-3'] },
      (v) => { v.minimumConductorM = 2 },
      (v) => { v.config.line.standOffM = 8 },
      (v) => { v.captures[0].rgbaBase64 = 'AAAA' },
      (v) => { v.physicalInspectionVerified = true },
    ]
    for (const edit of edits) { const v = JSON.parse(text); edit(v); expect(() => parsePowerLineRecording(JSON.stringify(v))).toThrow() }
    expect(() => parsePowerLineRecording('{"secret":PRIVATE}')).toThrow('Invalid power-line recording JSON')
  }, 30000)

  test('a review belongs to one image and one named conductor', async () => {
    const r = fly('nominal'), made = await createPowerLineReview(r, review())
    expect(made).toMatchObject({ lineId: 'example-span', visitId: 'line-visit-1', identityAuthenticated: false, physicalDefectVerified: false })
    expect(await validatePowerLineReview(r, made)).toEqual(made)
    await expect(createPowerLineReview(r, review({ pixel: [115, 10] }))).rejects.toThrow('background')
    await expect(createPowerLineReview(r, review({ conductorId: 'phase-9' }))).rejects.toThrow('named conductor')
    await expect(createPowerLineReview(r, review({ note: ' ' }))).rejects.toThrow(RangeError)
    const changed = structuredClone(r)
    changed.captures[1]!.rgba[0]! ^= 1
    await expect(validatePowerLineReview(changed, made)).rejects.toThrow('does not belong')
  }, 30000)

  test('compares visits by station without judging change', () => {
    const before = fly('nominal'), after = fly('wind-toward-line', 'line-visit-2')
    expect(comparePowerLineVisits(before, after)).toMatchObject({ comparable: true, defectChangeDetermined: false, pairs: [{ comparable: true }, { comparable: true }, { comparable: true }] })
    const partial = comparePowerLineVisits(before, fly('camera-loss', 'line-visit-3'))
    expect(partial.comparable).toBe(false)
    expect(partial.pairs.map(p => p.reasons)).toEqual([[], ['missing-capture'], ['missing-capture']])
    expect(() => comparePowerLineVisits(before, before)).toThrow(RangeError)
  }, 30000)
})

describe('opt-in ground friction', () => {
  const rest = (groundFriction: number, windMps: number) => {
    const body = createRigidBody({ positionM: [0, 0, 0], ...(groundFriction ? { groundFriction } : {}) })
    for (let i = 0; i < 1000; i++) body.step([0, 0, 0, 0], .004, { windMps: [0, windMps, 0] })
    return body.snapshot()
  }
  test('holds a resting aircraft in wind and lets a strong enough push slide it', () => {
    expect(Math.abs(rest(0, 5).positionM[1])).toBeGreaterThan(1)
    expect(rest(.6, 5)).toMatchObject({ positionM: [0, 0, 0], velocityMps: [0, 0, 0] })
    // Drag 0.4 kg/s at 30 m/s is 12 N, above 0.6 of the 14.7 N weight.
    expect(rest(.6, 30).positionM[1]).toBeGreaterThan(1)
  })
  test('refuses values and grounds it does not model', () => {
    for (const groundFriction of [-.1, 2, Number.NaN]) expect(() => createRigidBody({ groundFriction })).toThrow(RangeError)
    expect(() => createRigidBody({ groundFriction: .5, groundGradient: [.05, 0] })).toThrow(RangeError)
  })
})
