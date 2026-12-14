import { createHash } from 'node:crypto'
import { assessRoots, rootInputs } from './root-input'

export const soilHash = (text: string) => createHash('sha256').update(text).digest('hex')

export function rootPlan(text: string) {
  const inputs = rootInputs(text, soilHash(text))
  return inputs.bind(inputs.visits.map(soilHash))
}

export function compareRoots(plan: ReturnType<typeof rootPlan>, checks: Map<number, string>, asOfMs: number) {
  return assessRoots(plan, checks, asOfMs).comparison
}
