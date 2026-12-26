import { parseJsonSafe, utf8ByteLengthWithin } from '../shared/browser-files'
import { reviewTrial, trialConfusions, trialExercises, trialResponses } from './grower-trial'

export const groupLimit = 100
export const reportBytes = 16384

function median(values: number[]) {
  if (!values.length) return null
  values.sort((a, b) => a - b)
  const mid = Math.floor(values.length / 2)
  return values.length % 2 ? values[mid]! : (values[mid - 1]! + values[mid]!) / 2
}

function tally(options: readonly string[], values: string[]) {
  return Object.fromEntries(options.map(option => [option, values.filter(value => value === option).length]))
}

export function summarizeTrials(texts: string[]) {
  return trialGroup(texts).summary
}

export function parseTrialReport(text: string) {
  if (!utf8ByteLengthWithin(text, reportBytes)) throw new RangeError('Oversize report')
  const input = parseJsonSafe(text, () => { throw new TypeError('Invalid trial report JSON') })
  const report = reviewTrial(input)
  // Exported strings contain no whitespace or escapes. Reject repeated keys and lossy numbers.
  if (JSON.stringify(input) !== text.replace(/[ \t\r\n]/g, '')) throw new Error('Unexpected report encoding')
  return report
}

/** Count entire sessions. Different people can finish different tasks without hints. */
export function sessionOutcomes(reports: ReturnType<typeof reviewTrial>[]) {
  let allWithoutHints = 0, allWithHints = 0, notAllCompleted = 0
  for (const report of reports) {
    if (report.untouched.length || report.completed !== report.steps.length) notAllCompleted++
    else if (report.unassisted === report.completed) allWithoutHints++
    else allWithHints++
  }
  return { allWithoutHints, allWithHints, notAllCompleted }
}

export function trialGroup(texts: string[]) {
  if (texts.length < 2 || texts.length > groupLimit) throw new RangeError('Invalid session count')
  const seen = new Set<string>()
  const reports = texts.map((text) => {
    const report = parseTrialReport(text)
    const key = JSON.stringify(report)
    if (seen.has(key)) throw new Error('Repeated report')
    seen.add(key)
    return report
  })
  const { mode, profile, revision } = reports[0]!
  if (reports.some(row => row.mode !== mode || row.profile !== profile || row.revision !== revision))
    throw new Error('Mismatched sessions')
  const partial = reports.filter(row => !row.complete).length
  const tasks = trialExercises(profile).map(({ id, title }, index) => {
    const rows = reports.flatMap(row => row.steps.slice(index, index + 1))
    const completed = rows.filter(row => row.result === 'completed')
    const unassisted = completed.filter(row => row.hints === 0)
    return {
      id, title, attempted: rows.length, unattempted: reports.length - rows.length,
      completed: completed.length, incomplete: rows.filter(row => row.result === 'incomplete').length,
      interrupted: rows.filter(row => row.result === 'interrupted').length,
      unassisted: unassisted.length, medianUnassistedMs: median(unassisted.map(row => row.durationMs)),
      hints: rows.reduce((sum, row) => sum + row.hints, 0),
      requests: rows.reduce((sum, row) => sum + row.requests, 0),
      corrections: rows.reduce((sum, row) => sum + row.corrections, 0),
      confusion: tally(trialConfusions, rows.map(row => row.confusion)),
    }
  })
  const summary = {
    mode, profile, revision, sessions: reports.length, partial, complete: !partial,
    taskOutcomes: sessionOutcomes(reports),
    syntheticTasks: true, participantVerified: false, fieldAcceptanceVerified: false,
    responses: tally(trialResponses, reports.map(row => row.disposition)), tasks,
  }
  return { reports, summary }
}
