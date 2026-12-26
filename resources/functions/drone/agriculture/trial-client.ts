import { createObjectUrl, parseJsonSafe, readBoundedUtf8File, releaseObjectUrl } from '../shared/browser-files'
import { sha256HexWeb } from '../shared/digest-web'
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
  const sha256 = await sha256HexWeb(JSON.stringify(data))
  return JSON.stringify({ ...data, sha256 }, null, 2) + '\n'
}

export async function restoreCheckpoint(header: TrialHeader, file: File): Promise<TrialStep[]> {
  const text = await readBoundedUtf8File(file, 16384, () => { throw new TypeError('Invalid checkpoint size') })
  const saved = parseJsonSafe(text, () => { throw new TypeError('Mismatched checkpoint') }) as { kind?: unknown, steps?: TrialStep[] } | null
  // Rebuild from the newly confirmed header. Exact bytes also rule out
  // duplicate keys, extra metadata and final reports presented as drafts.
  if (!saved || saved.kind !== checkpointKind || !Array.isArray(saved.steps) || text !== await checkpointText(header, saved.steps))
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
  if (!(event.target instanceof Element)) return
  const section = event.target.closest('section')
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
  const url = createObjectUrl(new Blob([JSON.stringify(record, null, 2) + '\n'], { type: 'application/json' }))
  return { url, summary }
}

export function checkpointUrl(text: string) {
  return createObjectUrl(new Blob([text], { type: 'application/json' }))
}

export function releaseTrial(url: string) {
  releaseObjectUrl(url)
}

export async function readTrialGroup(source: HTMLInputElement | readonly File[]) {
  const files = Array.isArray(source) ? [...source] : Array.from((source as HTMLInputElement).files ?? [])
  if (!Array.isArray(source)) (source as HTMLInputElement).value = ''
  if (files.length < 2 || files.length > groupLimit || files.some(file => !file.name.endsWith('.json')))
    throw new Error('Invalid selection')
  const texts = await Promise.all(files.map(file => readBoundedUtf8File(file, reportBytes, () => { throw new Error('Invalid selection') })))
  return summarizeTrials(texts)
}

export function describeCounts(counts: Record<string, number>) {
  return Object.entries(counts).filter(([, count]) => count).map(([label, count]) => label.replaceAll('-', ' ') + ' ' + count).join(' · ') || 'No attempts'
}
