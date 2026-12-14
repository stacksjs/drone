import { harvestAssessment, harvestByteLimit } from './harvest'

const names = ['plan.csv', 'samples.csv', 'review.csv', 'independent.csv', 'outcomes.csv']

/** Read only the selected CSV sources. Recompute every decision locally. */
export async function readHarvestVisit(files: File[], asOf: string) {
  if (files.length < 2 || files.length > names.length) throw new TypeError('Invalid selection')
  const inputs = new Map<string, string>()
  for (const file of files) {
    if (!names.includes(file.name) || inputs.has(file.name) || file.size < 1 || file.size > harvestByteLimit)
      throw new TypeError('Invalid source')
    const bytes = await file.arrayBuffer()
    if (bytes.byteLength !== file.size) throw new TypeError('Invalid length')
    inputs.set(file.name, new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  }
  const plan = inputs.get('plan.csv'), samples = inputs.get('samples.csv')
  if (!plan || !samples) throw new TypeError('Missing sources')
  const { report } = await harvestAssessment(plan, samples, asOf, inputs.get('review.csv'), inputs.get('independent.csv'), inputs.get('outcomes.csv'))
  return report
}

export type HarvestVisit = Awaited<ReturnType<typeof readHarvestVisit>>

export function harvestRows(report: HarvestVisit | null) {
  if (!report) return []
  return report.zones.map((zone, index) => {
    const reference = report.validation?.zones[index]
    return {
      zone: zone.zone, decision: zone.decision,
      reasons: zone.reasons.map(reason => reason.replaceAll('-', ' ')).join(', '),
      reviewed: zone.review?.reviewedUtc ?? 'No grower review',
      check: reference?.check === 'present' ? 'within range' : reference?.check === 'absent' ? 'outside range' : 'unresolved',
      outcome: reference?.outcome?.disposition ?? 'unrecorded',
      readings: zone.samples.map(s => s.sample + ' · ' + s.valueBp / 100 + '% ± ' + s.errorBp / 100 + ' pp · ' + s.collectedUtc).join(' / ') || 'No original samples',
    }
  })
}
