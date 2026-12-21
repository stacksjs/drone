import { createHash } from 'node:crypto'
import { auditCrewTime } from './crew-time'
import { analyzeFarmCosts } from './cost-ledger'

export { farmCostsByteLimit } from './cost-ledger'

export function compareFarmCosts(text: string, crew?: string) {
  const analysis = analyzeFarmCosts(text)
  const { version, kind, evidence, task, currency, ...report } = analysis.report
  const sourceSha256 = createHash('sha256').update(text).digest('hex')
  const audit = crew === undefined ? {} : { crew: auditCrewTime(crew, sourceSha256, analysis) }
  return { version, kind, evidence, task, currency, sourceSha256, ...report, ...audit }
}
