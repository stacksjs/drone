import { expect, test } from 'bun:test'
import { describeRejectedSync } from '../../resources/functions/drone/payloads/sync-delay'

function split(age: number, before = 1020, after = 1021) {
  const reads = [before, after]
  return describeRejectedSync(1000, 1016, 89000 - age, () => reads.shift()!, { nowNs: () => 89000000000n })
}

test('Linux sync refusal separates asymmetric delays without sharing process origins', () => {
  expect(split(18)).toBe(', before worker timestamp [2, 3] ms, after worker timestamp [13, 14] ms')
  expect(split(7)).toBe(', before worker timestamp [13, 14] ms, after worker timestamp [2, 3] ms')
  expect(split(7.0625, 1020, 1020)).toBe(', before worker timestamp [12.937, 12.938] ms, after worker timestamp [3.062, 3.063] ms')
})

test('a bracket straddling a transit boundary cannot imply negative delay', () => {
  expect(split(20.5)).toBe(', before worker timestamp [0, 0.5] ms, after worker timestamp [15.5, 16] ms')
  expect(split(4.5)).toBe(', before worker timestamp [15.5, 16] ms, after worker timestamp [0, 0.5] ms')
})

test('unreliable clocks retain the refusal without attributing the delay', () => {
  const unavailable = ', worker timestamp split unavailable'
  for (const result of [split(22), split(3), split(-1), split(NaN), split(10, 1015), split(10, 1022), split(10, 1020, 1031),
    describeRejectedSync(1000, 1016, 89000, () => 1020, { nowNs() { throw new Error('clock unavailable') } })])
    expect(result).toBe(unavailable)
})
