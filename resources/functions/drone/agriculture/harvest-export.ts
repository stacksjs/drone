import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { utmPoint, utmRectangle } from '../mapping/utm'
import { sha256Hex } from '../shared/digest'
import { harvestMoisture, reviewHarvest, squareMm } from './harvest'
import type { compareHarvestVisits, harvestAssessment } from './harvest'
import { scoutingWorksheet } from './scouting'

const hash = sha256Hex

export async function writeHarvestField(directory: string, assessment: Awaited<ReturnType<typeof harvestAssessment>>, history?: {
  previous: { plan: string, samples: string, review: string, independent?: string, outcomes?: string }
  repeat: ReturnType<typeof compareHarvestVisits>
}) {
  const { report, plan, samples, review, independent, outcomes, survey } = assessment
  const { source, surveySha256, crs, validation } = report
  if (history) {
    const { previous, repeat } = history
    const digest = (text?: string) => text === undefined ? null : hash(text)
    const prior = await reviewHarvest(previous.plan, previous.samples, repeat.previousAsOfUtc, previous.review)
    if (prior.surveySha256 !== repeat.previousSurveySha256 || repeat.currentSurveySha256 !== surveySha256
      || repeat.currentIndependentSha256 !== digest(independent) || repeat.currentDispositionSha256 !== digest(outcomes)
      || repeat.previousIndependentSha256 !== digest(previous.independent)
      || repeat.previousDispositionSha256 !== digest(previous.outcomes)) throw new TypeError('Mismatched harvest comparison files')
  }
  const layers = [], blind = [], sites = []
  let vertices = 0
  for (const [i, zone] of report.zones.entries()) {
    const geometry = utmRectangle(zone, crs)
    vertices += geometry.coordinates[0]!.length
    if (vertices > 262144) throw new RangeError('Field map too large')
    const key = { sample: zone.zone, source, surveySha256 }
    const feature = { type: 'Feature', id: zone.zone, geometry }
    blind.push({ ...feature, properties: key })
    const actual = validation?.zones[i]
    const areaM2 = Number(squareMm(zone)) / 1e6
    layers.push({ ...feature, properties: {
      ...key, areaM2, asOfUtc: report.asOfUtc, decision: zone.decision, reasons: zone.reasons.join(','),
      moistureBand: harvestMoisture(zone), minBp: report.standard.minBp, maxBp: report.standard.maxBp,
      sites: zone.samples.length, reviewedUtc: zone.review?.reviewedUtc ?? null, harvestAuthorized: false,
      check: actual?.check ?? null, disposition: actual?.outcome?.disposition ?? null,
      change: history?.repeat.zones[i]?.change, reviewStatus: history?.repeat.zones[i]?.reviewStatus,
      previousDisposition: history?.repeat.zones[i]?.priorOutcome?.disposition,
      previousRecordedUtc: history?.repeat.zones[i]?.priorOutcome?.recordedUtc,
    } })
    for (const [role, readings] of [['original', zone.samples], ['independent', actual?.samples ?? []]] as const) {
      for (const reading of readings) sites.push({
        type: 'Feature', id: reading.sample,
        geometry: { type: 'Point', coordinates: utmPoint(crs, reading.eastMm / 1000, reading.northMm / 1000) },
        properties: { ...reading, role, zone: zone.zone, source, method: report.standard.method, utmCrs: crs },
      })
    }
  }
  const collection = (features: unknown[]) => JSON.stringify({ type: 'FeatureCollection', features }) + '\n'
  const entries = [
    { path: 'plan.csv', contents: plan }, { path: 'samples.csv', contents: samples },
    { path: 'survey.csv', contents: survey }, { path: 'report.json', contents: JSON.stringify({ ...report, repeat: history?.repeat }) + '\n' },
    { path: 'zones.geojson', contents: collection(layers) }, { path: 'sites.geojson', contents: collection(sites) },
    { path: 'blind/locations.geojson', contents: collection(blind) },
    { path: 'blind/checks.csv', contents: scoutingWorksheet(survey).csv },
  ]
  if (history) {
    for (const name of ['plan', 'samples', 'review', 'independent', 'outcomes'] as const) {
      const contents = history.previous[name]
      if (contents !== undefined) entries.push({ path: 'previous/' + name + '.csv', contents })
    }
  }
  if (review !== undefined) entries.push({ path: 'review.csv', contents: review })
  if (independent !== undefined && validation) entries.push({ path: 'independent.csv', contents: independent }, { path: 'checks.csv', contents: validation.csv })
  if (outcomes !== undefined) entries.push({ path: 'outcomes.csv', contents: outcomes })
  const files = entries.map(entry => ({ path: entry.path, bytes: Buffer.byteLength(entry.contents), sha256: hash(entry.contents) }))
  const manifest = JSON.stringify({ profile: 'harvest-field-v1', surveySha256, files }) + '\n'
  await writeCompletedArtifact(directory, entries, manifest)
  return { manifestSha256: hash(manifest), zones: layers.length, sites: sites.length }
}
