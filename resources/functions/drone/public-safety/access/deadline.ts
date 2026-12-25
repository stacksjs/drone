import { processSingleton } from '@stacksjs/actions/runtime'
import { PublicSafetyAccessError } from './errors'

// Private object identity metadata, never a response field, header or reusable capability.
const deadlines = processSingleton('@stacksjs/drone:public-safety-deadlines', () => new WeakMap<object, number>())

export function minDeadline(...values: Array<number | undefined>): number | undefined {
  let result: number | undefined
  for (const value of values) {
    if (value === undefined) continue
    if (!Number.isFinite(value)) return Number.NaN
    result = result === undefined ? value : Math.min(result, value)
  }
  return result
}
export function assertTokenDeadline(tokenDeadline: number | undefined): void {
  if (tokenDeadline !== undefined && (!Number.isFinite(tokenDeadline) || Date.now() >= tokenDeadline)) {
    throw new PublicSafetyAccessError(404, 'Incident is unavailable')
  }
}
export function incidentDeadline(value: unknown): number | undefined {
  return value !== null && typeof value === 'object' ? deadlines.get(value) : undefined
}
export function associateIncidentDeadline<T extends object>(value: T, deadline: number | undefined): T {
  if (deadline !== undefined) {
    const existing = deadlines.get(value)
    deadlines.set(value, existing === undefined ? deadline : minDeadline(existing, deadline)!)
  }
  return value
}
export function assertIncidentDeadline(value: unknown): void {
  const deadline = incidentDeadline(value)
  if (deadline !== undefined && (!Number.isFinite(deadline) || Date.now() >= deadline)) throw new PublicSafetyAccessError(404, 'Incident is unavailable')
}
/** Check after the transaction's actual COMMIT resolves, without changing the public DTO. */
export async function checkedIncidentResult<T>(pending: Promise<T>): Promise<T> {
  const value = await pending
  assertIncidentDeadline(value)
  return value
}
