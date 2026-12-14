import { int, record } from './patrol-input'

export const exercises = [
  { id: 'mapping', title: 'Survey evidence', page: '/mapping', prompt: 'Run a survey. Show me how you know it finished and find a photograph it recorded.', check: 'Look for a completed recording and a specific acknowledged PNG.' },
  { id: 'coverage', title: 'Missing coverage', page: '/agriculture', prompt: 'Compare the nominal and band-skew visits. Where would you still need to look, and why?', check: 'North is unseen. South has 0.320 m² missing. Missing samples cannot establish crop condition.' },
  { id: 'photo', title: 'Original image', page: '/agriculture', prompt: 'Show me the photograph behind one observed sample in the second visit.', check: 'Look for the south parcel source photo and its marked pixel. A layer preview alone is insufficient.' },
  { id: 'animal', title: 'Animal observation', page: '/agriculture', prompt: 'In a fresh nominal visit, record a practice animal label on one pixel. Show me what happens when you change photos and come back.', check: 'The label stays with the original photograph and pixel. Use fictional labels only.' },
  { id: 'water', title: 'Water simulation', page: '/application', prompt: 'Compare dry and metered aerial water runs, then try master-stuck. What can you tell about landing and water flow?', check: 'Dry flow is zero. Authorized metering has a dose map. A modeled landing alone cannot verify closure after the fault.' },
] as const

function choice(value: unknown, options: string[]) {
  if (typeof value !== 'string' || !options.includes(value)) throw new TypeError('Invalid trial response')
  return value
}

export function trialHeader(mode: unknown, revision: unknown, consent: unknown) {
  if (typeof revision !== 'string' || !/^[0-9a-f]{40}$/.test(revision) || consent !== true) throw new TypeError('Missing trial declaration')
  return { mode: choice(mode, ['rehearsal', 'grower-observed']), revision, consent: true }
}
export type TrialHeader = ReturnType<typeof trialHeader>

export function trialStep(value: unknown, index: number) {
  const row = record(value, 'task durationMs result requests hints corrections confusion')
  const task = exercises[index]?.id
  if (!task || row.task !== task) throw new TypeError('Unexpected trial task')
  return {
    task, durationMs: int(row.durationMs, 1, 86400000),
    result: choice(row.result, ['completed', 'incomplete', 'interrupted']),
    requests: int(row.requests, 0, 999), hints: int(row.hints, 0, 999), corrections: int(row.corrections, 0, 999),
    confusion: choice(row.confusion, ['none', 'navigation', 'language', 'evidence', 'interpretation', 'other', 'unsure']),
  }
}
export type TrialStep = ReturnType<typeof trialStep>

export function reviewTrial(input: unknown) {
  const data = record(input, 'profile mode revision consent steps disposition')
  if (data.profile !== 'grower-walkthrough-v1' || !Array.isArray(data.steps)
    || !data.steps.length || data.steps.length > exercises.length) throw new TypeError('Invalid walkthrough')
  const header = trialHeader(data.mode, data.revision, data.consent)
  const disposition = choice(data.disposition, ['would-use', 'needs-changes', 'would-decline', 'undecided', 'not-asked'])
  const steps = data.steps.map(trialStep)
  const untouched = exercises.slice(steps.length).map(task => task.id)
  const completed = steps.filter(row => row.result === 'completed')
  const unassisted = completed.filter(row => row.hints === 0)
  const complete = !untouched.length && !steps.some(row => row.result === 'interrupted') && disposition !== 'not-asked'
  return {
    ...header, disposition, steps, untouched, complete, completed: completed.length, unassisted: unassisted.length,
    elapsedMs: steps.reduce((sum, row) => sum + row.durationMs, 0),
    participantVerified: false, syntheticTasks: true, fieldAcceptanceVerified: false,
  }
}
