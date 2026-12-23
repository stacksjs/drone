import { createHash } from 'node:crypto'
import { compareAirframes } from './airframe-costs'
import { auditCrewTime } from './crew-time'
import { analyzeFarmCosts } from './cost-ledger'

export { farmCostsByteLimit } from './cost-ledger'

export function compareFarmCosts(text: string, crew?: string, airframes?: string) {
  const analysis = analyzeFarmCosts(text)
  const { version, kind, evidence, task, currency, ...report } = analysis.report
  const sourceSha256 = createHash('sha256').update(text).digest('hex')
  const audit = crew === undefined ? {} : { crew: auditCrewTime(crew, sourceSha256, analysis) }
  const quotes = airframes === undefined ? {} : { airframes: compareAirframes(airframes, analysis.report, sourceSha256) }
  // Say plainly that nothing here checked whether the mapping trips can be flown.
  const survey = task === 'mapping' ? { survey: { status: 'not-linked' as const } } : {}
  return { version, kind, evidence, task, currency, sourceSha256, ...report, ...audit, ...quotes, ...survey }
}
