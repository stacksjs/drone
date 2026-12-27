import { parseArgs } from 'node:util'
import inventory from '../docs/roadmap/upstream-inventory.json'
import issues from '../docs/roadmap/issues.json'
import audit from '../docs/parity-audit.json'
import { checkParityAudit, runParityEvidence } from './parity'
import type { ParityAudit } from './parity'
import { compareUpstreamSnapshot, verifyParitySources, verifyParityIssueLinks } from './parity-refresh'

if (import.meta.main) {
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2),
      strict: true,
      allowPositionals: false,
      options: {
        'run-evidence': { type: 'boolean', default: false },
        'verify-links': { type: 'boolean', default: false },
        'verify-sources': { type: 'boolean', default: false },
        'require-complete': { type: 'boolean', default: false },
        snapshot: { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
      },
    })
    if (values.help) {
      console.log('Usage: bun scripts/parity-check.ts [--run-evidence] [--verify-links] [--verify-sources] [--require-complete] [--snapshot <path>]')
      process.exit(0)
    }
    const execute = values['run-evidence']
    const verifyLinks = values['verify-links']
    const verifySources = values['verify-sources']
    const requireComplete = values['require-complete']
    const snapshotPath = values.snapshot
    if (snapshotPath !== undefined && (!snapshotPath || snapshotPath.startsWith('-'))) {
      throw new Error('Missing snapshot path')
    }
    const report = checkParityAudit(inventory, issues, audit as ParityAudit)
    const upstream = snapshotPath ? compareUpstreamSnapshot(inventory, audit as ParityAudit, await Bun.file(snapshotPath).json()) : null
    const linkErrors = verifyLinks && report.validAudit ? await verifyParityIssueLinks(issues) : null
    const sourceErrors = verifySources && report.validAudit ? await verifyParitySources(audit as ParityAudit, inventory) : null
    const evidence = execute && report.validAudit ? await runParityEvidence(audit as ParityAudit) : null
    console.log(JSON.stringify({ ...report, evidenceExecuted: !!evidence, execution: evidence ? { at: new Date().toISOString(), bun: Bun.version, platform: process.platform, architecture: process.arch } : null, evidence, sourceErrors, linkErrors, upstream }, null, 2))
    process.exitCode = !report.validAudit || linkErrors?.length || sourceErrors?.length || (requireComplete && !report.parityComplete) || evidence?.some(e => !e.passed) || upstream?.reviewRequired ? 1 : 0
  }
  catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1 }
}
