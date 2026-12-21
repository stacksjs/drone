import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { compareFarmCosts } from '../../resources/functions/drone/agriculture/costs'

const ledger = readFileSync('examples/farming-costs.csv', 'utf8')
const log = readFileSync('examples/farming-crew.csv', 'utf8')
function audit(source: string, input = log) {
  const text = input.replace(log.split('\n')[0]!, 'farm-crew-v1,' + Bun.SHA256.hash(source, 'hex'))
  return compareFarmCosts(source, text).crew!
}

test('paid minutes include simultaneous staff and rejected attempts without exposing the roster', () => {
  const crew = audit(ledger)
  expect(crew.intervals).toBe(13)
  expect(crew.sourceSha256).toBe(Bun.SHA256.hash(log, 'hex'))
  expect(crew.options[0]).toMatchObject({ crewMinutes: 140, activeMinutes: 125, concurrentCrewMinutes: 15, rejectedMinutes: 40,
    activityMinutes: { travel: 20, setup: 5, survey: 85, move: 5, supervision: 15, processing: 10 } })
  expect(crew.options[1]).toMatchObject({ crewMinutes: 90, activeMinutes: 50, concurrentCrewMinutes: 40 })
  expect(JSON.stringify(crew)).not.toMatch(/pilot|assistant|2026-09/)
  const partial = audit(ledger.replace('repeat,one,east,accepted', 'repeat,one,east,unknown'))
  expect(partial.options[0]).toMatchObject({ rejectedMinutes: 40, unknownMinutes: 40 })
  expect(partial.requiredSavings.map(row => row.fleet)).toEqual(['two'])
})

test('reject rebound, incomplete and double-booked time even where the total is unchanged', () => {
  expect(() => compareFarmCosts(ledger + '\n', log)).toThrow()
  const rows = log.trimEnd().split('\n')
  for (const input of [
    log.replace('assistant', 'pilot'), log.replace('crew-b', 'crew-a'),
    log.replace('first,pilot,travel', 'second,pilot,travel'),
    log.replace('first,pilot,travel', 'missing,pilot,travel'),
    log.replace('08:10:00Z', '08:09:00Z'), log.replace('08:10:00Z', '08:10:01Z'),
    log.replace('08:10:00Z', '08:00:00Z'), log.replace('09-01', '02-31'),
    log.replace('travel', 'off-duty'), log.replace('pilot', 'A B'),
    rows.slice(0, -1).join('\n'), log + rows[2] + '\n',
  ]) expect(() => compareFarmCosts(ledger, input)).toThrow()
  const unordered = [...rows.slice(0, 2), ...rows.slice(2).reverse()].join('\r\n')
  expect(audit(ledger, unordered).options).toEqual(audit(ledger).options)
})

test('crew savings round up from unrounded capital and distinguish impossibility from zero', () => {
  const price = (cents: number) => audit(ledger.replace('110000,0,4', cents + ',0,4')).requiredSavings[0]!
  expect(price(70800).seasonalMinutes).toBe(0)
  expect(price(70801).seasonalMinutes).toBe(1)
  expect(price(70960).seasonalMinutes).toBe(1)
  expect(price(70961).seasonalMinutes).toBe(2)
  expect(price(93200).seasonalMinutes).toBe(140)
  expect(price(93201).seasonalMinutes).toBeNull()
  expect(price(17701).firstSeasonMinutes).toBe(1)
  expect(price(110000).seasonalMinutesWithoutFleetCapital).toBe(0)
  expect(audit(ledger.replace('5000,2400', '5000,0')).requiredSavings[0]!.seasonalMinutes).toBeNull()
})
