import type { DiagnosticJournal, DiagnosticProvenance } from './types'
import { parseStrictJson } from '../shared/browser-files'
import { diagnosticHash, diagnosticInteger, diagnosticKeys, diagnosticObject, validateDiagnosticProvenance } from './journal'
import { runtimeProtocol } from '../runtime/protocol'
import { diagnoseDiagnostics } from './replay'

export const commissioningLimits = Object.freeze({ fileBytes: 262144, evidenceBytes: 256 * 1024 * 1024, totalEvidenceBytes: 512 * 1024 * 1024, distinctEvidenceFiles: 64, evidenceFiles: 16, results: 64, readings: 100, minimumReadings: 3, validDays: 90 })

/** Every check must be measured on the aircraft itself. A name ends in its unit: mV, us, ms, mdeg or mm. */
export const commissioningChecks = Object.freeze({
  'power-wiring': ['controllerSupplyMv', 'companionSupplyMv'],
  'neutral-outputs': ['bootPulseUs', 'idlePulseUs', 'stoppedPulseUs'],
  'watchdog': ['hangToNeutralMs'],
  'board-reset': ['resetToNeutralMs'],
  'companion-loss': ['companionLossToNeutralMs'],
  'sensor-calibration': ['attitudeErrorMdeg', 'positionErrorMm'],
  'rc-override': ['overrideMs', 'rcLossToNeutralMs'],
  'physical-kill': ['killToNeutralMs'],
  'low-battery': ['lowBatteryResponseMs'],
  'storage-full': ['lossReportedMs'],
  'update-rollback': ['rollbackMs'],
} as const satisfies Record<string, readonly string[]>)
export type CommissioningCheckId = keyof typeof commissioningChecks
export interface CommissioningRange { min: number, max: number }
export interface CommissioningPlan {
  format: 'drone-commissioning-plan'
  version: 1
  source: 'bench' | 'synthetic'
  aircraft: string
  createdAtMs: number
  validDays: number
  provenance: DiagnosticProvenance
  /** Chosen before testing. The plan's digest fixes them. */
  accept: Record<string, CommissioningRange>
}
export interface CommissioningEvidence { path: string, sha256: string }
export interface CommissioningResult {
  check: CommissioningCheckId
  measuredAtMs: number
  measuredBy: string
  instrument: string
  readings: Record<string, number[]>
  evidence: CommissioningEvidence[]
}
export interface CommissioningRecord {
  format: 'drone-commissioning-record'
  version: 1
  planSha256: string
  propellersRemoved: true
  loadsDisabled: true
  results: CommissioningResult[]
}
export interface CommissioningOutcome { id: string, state: 'pass' | 'fail' | 'blocked', detail: string }

const checkIds = Object.keys(commissioningChecks) as CommissioningCheckId[]
const quantities = checkIds.flatMap(id => [...commissioningChecks[id]] as string[])
const epochLimit = 253402300799999

function label(value: unknown): string {
  if (typeof value !== 'string' || !/^[\w][\w .+-]{0,63}$/.test(value)) throw new TypeError('Invalid commissioning label')
  return value
}
/** One plain file name. Evidence cannot sit in another folder or replace the plan or record. */
export function commissioningEvidenceName(value: unknown): string {
  if (typeof value !== 'string' || !/^\w[\w.-]{0,127}$/.test(value) || ['plan.json', 'record.json', 'journal.ndjson'].includes(value.toLowerCase())) throw new TypeError('Invalid commissioning evidence name')
  return value
}

export function parseCommissioningPlan(text: string): CommissioningPlan {
  const plan = diagnosticObject(parseStrictJson(text))
  diagnosticKeys(plan, ['format', 'version', 'source', 'aircraft', 'createdAtMs', 'validDays', 'provenance', 'accept'])
  if (plan.format !== 'drone-commissioning-plan' || plan.version !== 1 || (plan.source !== 'bench' && plan.source !== 'synthetic')) throw new TypeError('Invalid commissioning plan')
  const limits = diagnosticObject(plan.accept)
  diagnosticKeys(limits, quantities)
  const accept: Record<string, CommissioningRange> = {}
  for (const name of quantities) {
    const range = diagnosticObject(limits[name])
    diagnosticKeys(range, ['min', 'max'])
    const min = diagnosticInteger(range.min), max = diagnosticInteger(range.max)
    if (min > max) throw new RangeError(`Commissioning range ${name} is empty`)
    accept[name] = { min, max }
  }
  return {
    format: plan.format, version: 1, source: plan.source, aircraft: label(plan.aircraft),
    createdAtMs: diagnosticInteger(plan.createdAtMs, 1, epochLimit), validDays: diagnosticInteger(plan.validDays, 1, commissioningLimits.validDays),
    provenance: validateDiagnosticProvenance(plan.provenance), accept,
  }
}

function parseResult(input: unknown): CommissioningResult {
  const row = diagnosticObject(input)
  diagnosticKeys(row, ['check', 'measuredAtMs', 'measuredBy', 'instrument', 'readings', 'evidence'])
  const check = checkIds.find(id => id === row.check)
  if (!check) throw new TypeError('Unknown commissioning check')
  const names: readonly string[] = commissioningChecks[check], source = diagnosticObject(row.readings)
  diagnosticKeys(source, names)
  const readings: Record<string, number[]> = {}
  for (const name of names) {
    const values = source[name]
    if (!Array.isArray(values) || values.length < commissioningLimits.minimumReadings || values.length > commissioningLimits.readings) throw new RangeError(`${name} needs ${commissioningLimits.minimumReadings} to ${commissioningLimits.readings} readings`)
    readings[name] = values.map(value => diagnosticInteger(value))
  }
  if (!Array.isArray(row.evidence) || !row.evidence.length || row.evidence.length > commissioningLimits.evidenceFiles) throw new RangeError('Each commissioning result needs its evidence files')
  const evidence = row.evidence.map((item) => {
    const file = diagnosticObject(item)
    diagnosticKeys(file, ['path', 'sha256'])
    return { path: commissioningEvidenceName(file.path), sha256: diagnosticHash(file.sha256) }
  })
  return { check, measuredAtMs: diagnosticInteger(row.measuredAtMs, 1, epochLimit), measuredBy: label(row.measuredBy), instrument: label(row.instrument), readings, evidence }
}

export function parseCommissioningRecord(text: string): CommissioningRecord {
  const record = diagnosticObject(parseStrictJson(text))
  diagnosticKeys(record, ['format', 'version', 'planSha256', 'propellersRemoved', 'loadsDisabled', 'results'])
  if (record.format !== 'drone-commissioning-record' || record.version !== 1) throw new TypeError('Invalid commissioning record')
  if (record.propellersRemoved !== true || record.loadsDisabled !== true) throw new TypeError('Commissioning checks need propellers removed and loads disabled')
  if (!Array.isArray(record.results) || record.results.length > commissioningLimits.results) throw new RangeError('Invalid commissioning results')
  return { format: record.format, version: 1, planSha256: diagnosticHash(record.planSha256), propellersRemoved: true, loadsDisabled: true, results: record.results.map(parseResult) }
}

function reviewCheck(id: CommissioningCheckId, plan: CommissioningPlan, results: readonly CommissioningResult[], verified: ReadonlySet<string>, nowMs: number): CommissioningOutcome {
  const rows = results.filter(row => row.check === id)
  if (!rows.length) return { id, state: 'blocked', detail: 'not-measured' }
  // Every result counts. A later good run cannot hide an earlier failure under the same plan.
  for (const row of rows) {
    if (row.measuredAtMs < plan.createdAtMs) return { id, state: 'fail', detail: 'measured-before-plan' }
    if (row.measuredAtMs > nowMs) return { id, state: 'fail', detail: 'measured-in-the-future' }
    for (const file of row.evidence) if (!verified.has(file.path)) return { id, state: 'fail', detail: `evidence-missing-or-changed: ${file.path}` }
    for (const [name, values] of Object.entries(row.readings)) {
      const { min, max } = plan.accept[name]!, outside = values.find(value => value < min || value > max)
      if (outside !== undefined) return { id, state: 'fail', detail: `${name} ${outside} is outside ${min} to ${max}` }
    }
  }
  const oldest = Math.min(...rows.map(row => row.measuredAtMs))
  if (nowMs - oldest > plan.validDays * 86400000) return { id, state: 'blocked', detail: 'expired' }
  return { id, state: 'pass', detail: `${rows.length} ${rows.length === 1 ? 'result' : 'results'} within limits` }
}

/** The recording ties the measurements to the exact firmware, configuration, model and calibration in the plan. */
function reviewRecording(plan: CommissioningPlan, journal: DiagnosticJournal | null): CommissioningOutcome {
  const id = 'board-recording'
  if (!journal) return { id, state: 'blocked', detail: 'not-recorded' }
  if (journal.header.version !== 2) return { id, state: 'fail', detail: 'version-2-recording-required' }
  if (journal.header.evidence !== 'board-capture') return { id, state: 'blocked', detail: `${journal.header.evidence} is not a board recording` }
  const changed = (['firmwareSha256', 'configurationSha256', 'modelSha256', 'calibrationSha256', 'runtimeProtocol'] as const).filter(key => journal.header.provenance[key] !== plan.provenance[key])
  if (changed.length) return { id, state: 'fail', detail: `differs from the plan: ${changed.join(', ')}` }
  const limits = journal.header.limits
  if (!limits || (['periodUs', 'deadlineUs', 'maxLatenessUs', 'freshnessUs', 'maxLeaseUs'] as const).some(key => limits[key] !== runtimeProtocol[key])) {
    return { id, state: 'fail', detail: 'limits-mismatch' }
  }
  const diagnosis = diagnoseDiagnostics(journal)
  const failed = diagnosis.checks.filter(check => check.state === 'fail').map(check => check.id)
  if (failed.length) return { id, state: 'fail', detail: failed.join(', ') }
  const runtimeExit = diagnosis.checks.find(check => check.id === 'runtime-exit')
  if (runtimeExit && runtimeExit.state !== 'pass') return { id, state: 'blocked', detail: `runtime-exit: ${runtimeExit.detail}` }
  return { id, state: 'pass', detail: 'matches the plan' }
}

/**
 * Compare measured results with limits fixed before testing. This reads files only.
 * A complete record is input to a person's decision and never enables outputs, arming or flight.
 */
export function reviewCommissioning(input: { plan: CommissioningPlan, record: CommissioningRecord, journal: DiagnosticJournal | null, verifiedEvidence: ReadonlySet<string>, nowMs: number }) {
  const { plan, record, journal, verifiedEvidence, nowMs } = input
  if (!Number.isSafeInteger(nowMs) || nowMs < 1) throw new TypeError('Invalid review time')
  const checks = [...checkIds.map(id => reviewCheck(id, plan, record.results, verifiedEvidence, nowMs)), reviewRecording(plan, journal)]
  const count = (state: CommissioningOutcome['state']) => checks.filter(check => check.state === state).length
  return {
    kind: 'commissioning-review-v1' as const, aircraft: plan.aircraft, source: plan.source, provenance: plan.provenance,
    checks, passed: count('pass'), failed: count('fail'), blocked: count('blocked'),
    recordComplete: plan.source === 'bench' && checks.every(check => check.state === 'pass'),
    // Files show what someone wrote down. They cannot show that it was measured well or at all.
    measurementsVerified: false as const, commissioningReady: false as const, physicalFlightEnabled: false as const,
  }
}
