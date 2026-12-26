import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Real HTTP/Auth/Gates and disposable file-backed SQLite. This does not authorize a vehicle.
async function runFixture(variant: string, nativeRoutes = false) {
  const result = await runIsolatedBun({
    prefix: 'drone-patrol-review-',
    script: `${import.meta.dir}/../fixtures/patrol-review/create-read.ts`,
    dbFile: 'review.sqlite',
    env: {
      PATROL_REVIEW_CASE: variant,
      PATROL_NATIVE_ROUTES: String(nativeRoutes),
    },
    timeoutMs: 60_000,
    logPrefixes: ['PASS ', '{"label"'],
  })
  expect(result.timedOut).toBe(false)
  expect(result.code, `${result.stdout}\n${result.stderr}`).toBe(0)
  expect(result.stdout).toContain('PASS native patrol create and owner read without execution')
  if (variant === 'corruption') expect(result.stdout).toContain('PASS native patrol corrupt stored dates, due tuples and raw JSON bounds refuse without read repair')
  if (variant === 'invalid-primitives') expect(result.stdout).toContain('PASS native patrol exact primitive boundaries reject trailing newline and nonselected frames')
  if (variant === 'quota') expect(result.stdout).toContain('PASS native single-process sixteen-schedule capacity and exact creation receipt at capacity')
  if (variant === 'rollback') expect(result.stdout).toContain('PASS actual audit INSERT failure rolls back patrol schedule and both occurrence rows')
  if (variant === 'access') expect(result.stdout).toContain('PASS native patrol current access, private projections, canonical intent and original-token create receipts')
}

test('native patrol owner creates immutable declared intent and reads its private bounded audit', () => runFixture('create-read'), 70000)
test('native patrol access and original-token receipts preserve private immutable owner intent', () => runFixture('access'), 70000)

test('native patrol sixteen-schedule quota preserves a creation receipt at capacity', () => runFixture('quota'), 70000)
test('native patrol audit persistence failure rolls back the complete new ledger', () => runFixture('rollback'), 70000)
test('native patrol exact primitive boundaries refuse malformed declared intent', () => runFixture('invalid-primitives'), 70000)
test('native patrol private reads refuse corrupt stored schema and canonical joins without repair', () => runFixture('corruption'), 70000)
test('native patrol create and read pass through the native route table', () => runFixture('create-read', true), 70000)

test('native patrol deny-only reviewer commits terminal denial and historical receipt', () => runFixture('denial'), 70000)

test('native patrol approval is consumed once and historical receipts survive later transitions', () => runFixture('consume'), 70000)

test('native patrol decision and consume require current grants original token and exact request namespace', () => runFixture('decision-access'), 70000)

test('native patrol transition audit failure rolls back review and consumption CAS', () => runFixture('transition-rollback'), 70000)

test('native patrol synthetic matching future history remains readable while new UTC transition refuses', () => runFixture('future-history'), 70000)
test('native patrol synthetic expired approved history is read only and replay never renews eligibility', () => runFixture('expired-history'), 70000)

test('native patrol genuine original token expiry bounds approval lifetime and current authentication', () => runFixture('token-deadline'), 70000)
test('native patrol full historical fold refuses corrupt transition facts on read and replay', () => runFixture('fold-corruption'), 70000)

test('native patrol fresh process reads two consumed tuples and every historical receipt from SQLite', () => runFixture('restart'), 70000)

test('native patrol synthetic consumed receipt remains historical after its approval expiry', () => runFixture('expired-consumed-history'), 70000)

test('native patrol observed SQLite writer busy returns503 without protected writes or retry', () => runFixture('busy'), 70000)

test('native patrol approval consumption and receipt lookup pass through native route dispatch', () => runFixture('consume', true), 70000)
