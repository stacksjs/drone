import type { TrialHeader, TrialStep } from './grower-trial'
import { trialExercises, reviewTrial, trialHeader, trialStep } from './grower-trial'

export function startTrial(form: HTMLFormElement) {
  const data = new FormData(form)
  const session = trialHeader(data.get('mode'), data.get('revision'), data.get('consent') === 'yes', data.get('profile'))
  form.reset()
  return session
}

export function clearTrialForms(event: Event) {
  const section = (event.target as HTMLElement).closest('section')
  for (const form of Array.from(section?.querySelectorAll('form') ?? [])) form.reset()
}

export function trialClock() {
  return performance.now()
}

export function saveStep(form: HTMLFormElement, index: number, durationMs: number, profile: string) {
  const data = new FormData(form)
  function count(key: string) {
    const value = data.get(key)
    if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,2})$/.test(value)) throw new Error('Invalid count')
    return Number(value)
  }
  const row = trialStep({
    task: trialExercises(profile)[index]?.id, durationMs, result: data.get('result'), confusion: data.get('confusion'),
    requests: count('requests'), hints: count('hints'), corrections: count('corrections'),
  }, index, profile)
  form.reset()
  return row
}

export function exportTrial(header: TrialHeader, steps: TrialStep[], form: HTMLFormElement) {
  const record = { ...header, steps, disposition: new FormData(form).get('disposition') }
  const summary = reviewTrial(record)
  const url = URL.createObjectURL(new Blob([JSON.stringify(record, null, 2) + '\n'], { type: 'application/json' }))
  return { url, summary }
}

export function releaseTrial(url: string) {
  if (url) URL.revokeObjectURL(url)
}
