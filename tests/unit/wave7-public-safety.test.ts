import { describe, expect, test } from 'bun:test'
import { matchesGateUserId } from '../../resources/functions/drone/public-safety/access/policy'

describe('Wave 7 Chunk 10 public-safety Gate and purge hardening', () => {
  test('matchesGateUserId normalizes number, numeric string, and bigint user IDs safely', () => {
    expect(matchesGateUserId({ id: 42 }, 42)).toBe(true)
    expect(matchesGateUserId({ id: '42' }, 42)).toBe(true)
    expect(matchesGateUserId({ id: 42n }, 42)).toBe(true)
    expect(matchesGateUserId({ id: '042' }, 42)).toBe(false)
    expect(matchesGateUserId({ id: '43' }, 42)).toBe(false)
    expect(matchesGateUserId({ id: 43n }, 42)).toBe(false)
    expect(matchesGateUserId({ id: -1n }, 42)).toBe(false)
    expect(matchesGateUserId({ id: BigInt(Number.MAX_SAFE_INTEGER) + 1n }, 42)).toBe(false)
    expect(matchesGateUserId(null, 42)).toBe(false)
    expect(matchesGateUserId({}, 42)).toBe(false)
  })
})
