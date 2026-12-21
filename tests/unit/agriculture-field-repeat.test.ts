import { expect, test } from 'bun:test'
import seed from '../../resources/functions/drone/agriculture/demo-seed.json'
import { compareFieldRepeat, planFieldRepeat } from '../../resources/functions/drone/agriculture/field-repeat'
import { sharedHomeSurvey } from '../../scripts/qualify-farm-optics'
import { timedStripVisit } from '../../scripts/qualify-strip-map'

const strips = sharedHomeSurvey('twelve-loaded')
const limits = { swapSeconds: 180, reviewSeconds: 60, moveMinutes: 3, fieldMinutes: 545, chargedPacks: 25, packSeconds: 720 }

test('a missed set uses its own pack and adds a swap, full flight and separate inspection at the same site', () => {
  const baseline = timedStripVisit(0)
  expect(baseline.schedule.elapsedSeconds).toBe(24 * (697 + 60) + 23 * 180 + 11 * 180)
  for (let flight = 1; flight <= 24; flight++) {
    const { slots, received, schedule } = timedStripVisit(flight)
    expect(schedule.attempts).toHaveLength(25)
    expect(schedule.elapsedSeconds).toBe(baseline.schedule.elapsedSeconds + 937)
    expect(schedule.attempts[flight - 1]).toMatchObject({ missing: true, pack: flight, site: Math.ceil(flight / 2) })
    expect(schedule.attempts[flight]).toMatchObject({ missing: false, attempt: 2, pack: flight + 1, site: Math.ceil(flight / 2) })
    expect(slots.filter(row => row.missing)).toHaveLength(20)
    expect(received.filter(row => row.attempt === 2)).toHaveLength(20)
    expect(received.every((row, i) => row.slot === i && !row.missing
      && row.offsetMs === baseline.received[i]!.offsetMs + (i < (flight - 1) * 20 ? 0 : 937000))).toBe(true)
    expect(received.filter(row => row.attempt === 2).map(row => row.slot))
      .toEqual(slots.filter(row => row.missing).map(row => row.slot))
  }
})

test('a missing spare cannot be covered by unused field time, and a spare cannot restore endurance', () => {
  expect(planFieldRepeat(strips, { ...limits, chargedPacks: 24 }, 16).excess.packs).toBe(1)
  expect(planFieldRepeat(strips, { ...limits, fieldMinutes: 420 }, 16).excess.fieldSeconds).toBe(25)
  expect(planFieldRepeat(strips, { ...limits, fieldMinutes: 421, packSeconds: 697 }, 16).fitsForecast).toBe(true)
  expect(planFieldRepeat(strips, { ...limits, packSeconds: 696 }, 16).excess.flightSeconds).toBe(1)
  for (const bad of [-1, 25, .5, NaN]) expect(() => planFieldRepeat(strips, limits, bad)).toThrow()
  for (const change of [{ reviewSeconds: 0 }, { swapSeconds: 181 }, { moveMinutes: -1 }, { fieldMinutes: NaN }])
    expect(() => planFieldRepeat(strips, { ...limits, ...change }, 1)).toThrow()
  expect(() => planFieldRepeat(sharedHomeSurvey('seven-loaded'), limits, 1)).toThrow()
})

test('a same-site repeat keeps the rejected attempt and its supplies, saves one trip and buys one spare', () => {
  const quote = (change = {}) => compareFieldRepeat(strips, { ...limits, ...change }, 16, seed.sharedLedger, 100,
    [{ band: 433, source: 'example', twoPackCents: 143435 }, { band: 915, source: null }])
  const result = quote()
  expect(result.repeat.simulatorBlockers).toEqual(strips.simulatorBlockers)
  expect(result.physicalFlightEnabled).toBe(false)
  expect(result.offers[1]!.prices).toEqual([])
  expect(result.offers[0]!.prices).toMatchObject([
    { name: 'full-return', trips: 5, packs: 24, crewMinutes: 2525, otherCents: 2300, travelCents: 7500, purchaseCents: 275435, seasonalCents: 194659 },
    { name: 'same-site', trips: 4, packs: 25, crewMinutes: 2036, otherCents: 2300, travelCents: 6000, purchaseCents: 281435, seasonalCents: 175099 },
  ])
  for (const change of [{ chargedPacks: 24 }, { fieldMinutes: 420 }])
    expect(quote(change).offers[0]!.prices.map(row => row.name)).toEqual(['full-return'])
  for (const change of [{ chargedPacks: 23 }, { fieldMinutes: 404 }, { packSeconds: 696 }])
    expect(quote(change).offers[0]!.prices).toEqual([])
})
