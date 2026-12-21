import type { compareHarvestVisits } from './harvest'
import { harvestAgeLimit, harvestAssessment, harvestByteLimit, harvestInterval, harvestMoisture, olderThanHarvestWindow } from './harvest'

export function harvestArea(value?: number) {
  if (value === undefined) return ''
  if (value > 0 && value < 0.001) return 'Under 0.001 ha'
  return Number(value.toFixed(3)) + ' ha'
}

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

type Repeat = ReturnType<typeof compareHarvestVisits>
function harvestRecords(report: HarvestVisit, repeat?: Repeat | null) {
  if (repeat && (repeat.currentSurveySha256 !== report.surveySha256
    || repeat.currentIndependentSha256 !== (report.validation?.independentSha256 ?? null)
    || repeat.currentDispositionSha256 !== (report.validation?.dispositionSha256 ?? null))) throw new TypeError('Mismatched harvest comparison')
  return new Map(repeat?.zones.filter(zone => zone.reviewStatus === 'verify-harvest')
    .map(zone => [zone.zone, zone.priorOutcome!.recordedUtc]))
}

export function harvestRows(report: HarvestVisit | null, repeat?: Repeat | null) {
  if (!report) return []
  const records = harvestRecords(report, repeat)
  return report.zones.map((zone, index) => {
    const reference = report.validation?.zones[index]
    return {
      zone: zone.zone, verifyRecordedUtc: records.get(zone.zone), decision: zone.decision, comparison: comparison(zone.decision, reference?.check),
      reasons: zone.reasons.map(reason => reason.replaceAll('-', ' ')).join(', '),
      reviewed: zone.review?.reviewedUtc ?? 'No grower review',
      check: reference?.check === 'present' ? 'within range' : reference?.check === 'absent' ? 'outside range' : 'unresolved',
      outcome: reference?.outcome?.disposition ?? 'unrecorded',
      readings: zone.samples.map(s => s.sample + ' · ' + s.valueBp / 100 + '% ± ' + s.errorBp / 100 + ' pp · ' + s.collectedUtc).join(' / ') || 'No original samples',
    }
  })
}

function comparison(decision: string, check: string | undefined) {
  if (decision === 'unknown') return 'Unknown'
  if (!check || check === 'unchecked') return 'Unconfirmed'
  if (decision === 'ready') return check === 'present' ? 'Ready agreed' : 'False ready'
  return check === 'absent' ? 'Hold agreed' : 'Missed ready'
}

/** North-up UTM overview. A selection only changes focus, never the historical assessment. */
export function harvestMap(report: HarvestVisit | null, selection: string, zoom: boolean, repeat?: Repeat | null) {
  if (!report) return null
  const records = harvestRecords(report, repeat)
  const { zones, validation } = report
  const selected = selection ? zones.find(zone => zone.zone === selection) : zones[0]
  if (!selected) return null
  const visible = zoom ? [selected] : zones
  const west = Math.min(...visible.map(z => z.westMm)), east = Math.max(...visible.map(z => z.eastMm))
  const south = Math.min(...visible.map(z => z.southMm)), north = Math.max(...visible.map(z => z.northMm))
  const scale = 288 / Math.max(east - west, north - south)
  const x = (mm: number) => 160 + (mm - (west + east) / 2) * scale
  const y = (mm: number) => 160 - (mm - (south + north) / 2) * scale
  const fills: Record<string, string> = {
    'Verify harvest': '#713f9e', 'False ready': '#9f3546', 'Missed ready': '#9f3546', 'Ready agreed': '#12614f',
    'Hold agreed': '#244f83', Unknown: '#3f3f46', Unconfirmed: '#724619',
  }
  const plots = zones.map((z, index) => {
    const verifyRecordedUtc = records.get(z.zone)
    const assessment = comparison(z.decision, validation?.zones[index]?.check)
    const status = verifyRecordedUtc ? 'Verify harvest' : assessment
    const width = (z.eastMm - z.westMm) * scale, height = (z.northMm - z.southMm) * scale
    const label = String(index + 1)
    return {
      id: z.zone, index, number: label, status, assessment, verifyRecordedUtc, fill: fills[status], selected: z === selected,
      label: width >= 14 + 8 * label.length && height >= 24 ? label : '',
      x: x(z.westMm), y: y(z.northMm), width, height,
    }
  })
  const index = zones.indexOf(selected), reference = validation?.zones[index]
  // Navigate in plan order even when the map shows just the focused plot.
  // A recorded cut takes precedence over all moisture comparisons.
  function queue(matches: (plot: typeof plots[number], i: number) => boolean) {
    const targets = plots.filter(matches)
    const next = targets.find(plot => plot.index > index) ?? targets[0]
    return { count: targets.length, next: next?.id }
  }
  const verify = queue(plot => plot.status === 'Verify harvest')
  const unknowns = queue(plot => plot.status === 'Unknown')
  function unresolved(decision: 'ready' | 'hold', error: 'False ready' | 'Missed ready') {
    const pending = queue((plot, i) => plot.status === 'Unconfirmed' && zones[i]!.decision === decision)
    const min = plots.filter(plot => plot.status === error).length
    return { ...pending, min, max: min + pending.count }
  }
  const evidence = (sample: typeof selected.samples[number]) => {
    const { low, high, band } = harvestInterval(sample, report.standard)
    const comparison = band === 'uncertain' ? 'overlaps a limit' : band + ' range'
    const stale = olderThanHarvestWindow(sample.collectedUtc, report.asOfUtc, report.standard.maxAgeMinutes)
    const limit = new Date(harvestAgeLimit(sample.collectedUtc, report.standard.maxAgeMinutes)).toISOString().replace('.000Z', 'Z')
    return low / 100 + '% to ' + high / 100 + '% · ' + comparison
      + (stale ? ' · Stale at cutoff' : ' · Within age limit at cutoff') + ' · Last included time ' + limit
  }
  const locations = (samples: typeof selected.samples) => samples.map(s => ({
    x: x(s.eastMm), y: y(s.northMm), sample: s.sample,
    text: s.sample + ' · ' + s.valueBp / 100 + '% ± ' + s.errorBp / 100 + ' pp · ' + s.collectedUtc,
    evidence: evidence(s),
    location: s.eastMm / 1000 + ' E / ' + s.northMm / 1000 + ' N · ± ' + s.errorMm / 1000 + ' m',
  }))
  return {
    plots, visible: plots.filter(p => !zoom || p.selected), focus: plots[index]!,
    area: harvestArea((selected.eastMm - selected.westMm) * (selected.northMm - selected.southMm) / 1e10),
    bounds: selected.westMm / 1000 + ' to ' + selected.eastMm / 1000 + ' E · ' + selected.southMm / 1000 + ' to ' + selected.northMm / 1000 + ' N',
    widthM: (east - west) / 1000, heightM: (north - south) / 1000,
    original: locations(selected.samples), independent: locations(reference?.samples ?? []),
    reasons: selected.reasons.map(reason => reason.replaceAll('-', ' ')).join(', '),
    referenceReasons: reference?.reasons.map(reason => reason.replaceAll('-', ' ')).join(', '),
    moisture: harvestMoisture(selected), range: report.standard.minBp / 100 + '% to ' + report.standard.maxBp / 100 + '%',
    decision: selected.decision, reviewed: selected.review?.reviewedUtc, outcome: reference?.outcome,
    disagreements: plots.filter(p => p.status === 'False ready' || p.status === 'Missed ready').length,
    unknown: unknowns.count, unknowns, verify,
    ready: unresolved('ready', 'False ready'), hold: unresolved('hold', 'Missed ready'),
  }
}
