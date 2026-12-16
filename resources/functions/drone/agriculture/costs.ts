import { createHash } from 'node:crypto'
import { calculateFarmCosts } from './cost-ledger'

export { farmCostsByteLimit } from './cost-ledger'

export function compareFarmCosts(text: string) {
  const { version, kind, evidence, task, currency, ...report } = calculateFarmCosts(text)
  return { version, kind, evidence, task, currency, sourceSha256: createHash('sha256').update(text).digest('hex'), ...report }
}
