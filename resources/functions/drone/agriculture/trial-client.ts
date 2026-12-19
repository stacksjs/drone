import { groupLimit, reportBytes, summarizeTrials } from './trial-summary'
import type { TrialHeader, TrialStep } from './grower-trial'
import { trialExercises, reviewTrial, trialHeader, trialStep } from './grower-trial'

const checkpointKind = 'grower-checkpoint-v1'

/** The digest catches changed files. It cannot identify the observer or participant. */
export async function checkpointText(header: TrialHeader, steps: TrialStep[]) {
  const session = trialHeader(header.mode, header.revision, header.consent, header.profile)
  const checked = reviewTrial({ ...session, steps, disposition: 'not-asked' })
  if (!checked.untouched.length) throw new TypeError('Use the final report')
  const data = { kind: checkpointKind, ...session, steps: checked.steps }
  const bytes = new TextEncoder().encode(JSON.stringify(data))
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  const sha256 = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  return JSON.stringify({ ...data, sha256 }, null, 2) + '\n'
}

export async function restoreCheckpoint(header: TrialHeader, file: File): Promise<TrialStep[]> {
  if (!file.size || file.size > 16384) throw new TypeError('Invalid checkpoint size')
  const bytes = await file.arrayBuffer()
  if (bytes.byteLength !== file.size) throw new TypeError('Incomplete checkpoint')
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  const saved = JSON.parse(text)
  // Rebuild from the newly confirmed header. Exact bytes also rule out
  // duplicate keys, extra metadata and final reports presented as drafts.
  if (saved?.kind !== checkpointKind || text !== await checkpointText(header, saved.steps))
    throw new TypeError('Mismatched checkpoint')
  return saved.steps
}

export async function startTrial(form: HTMLFormElement) {
  const data = new FormData(form)
  const session = trialHeader(data.get('mode'), data.get('revision'), data.get('consent') === 'yes', data.get('profile'))
  const input = form.elements.namedItem('checkpoint') as HTMLInputElement
  const file = input.files?.[0]
  const steps = file ? await restoreCheckpoint(session, file) : []
  const current = new FormData(form)
  if (input.files?.[0] !== file || ['mode', 'revision', 'profile', 'consent'].some(key => current.get(key) !== data.get(key)))
    throw new TypeError('Trial setup changed during import')
  form.reset()
  return { session, steps }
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

export function checkpointUrl(text: string) {
  return URL.createObjectURL(new Blob([text], { type: 'application/json' }))
}

export function releaseTrial(url: string) {
  if (url) URL.revokeObjectURL(url)
}

export async function readTrialGroup(input: HTMLInputElement) {
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length < 2 || files.length > groupLimit || files.some(file => file.size > reportBytes || !file.name.endsWith('.json')))
    throw new Error('Invalid selection')
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const texts = await Promise.all(files.map(async file => decoder.decode(await file.arrayBuffer())))
  return summarizeTrials(texts)
}

export function describeCounts(counts: Record<string, number>) {
  return Object.entries(counts).filter(([, count]) => count).map(([label, count]) => label.replaceAll('-', ' ') + ' ' + count).join(' · ') || 'No attempts'
}
