import { createHash } from 'node:crypto'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { utmPoint } from '../mapping/utm'
import { reviewHarvest, validateHarvest } from './harvest'
import { scoutingWorksheet } from './scouting'

type Zone = ReturnType<typeof reviewHarvest>['zones'][number]
const hash = (text: string) => createHash('sha256').update(text).digest('hex')

function rectangle(zone: Zone, crs: string) {
  const { westMm: w, eastMm: e, southMm: s, northMm: n } = zone
  const ring: number[][] = []
  function edge(x: number, y: number, dx: number, dy: number) {
    const steps = Math.ceil(Math.hypot(dx, dy) / 50000)
    if (steps > 2000) throw new RangeError('Zone too large for field map')
    for (let i = 0; i < steps; i++) ring.push(utmPoint(crs, (x + dx * i / steps) / 1000, (y + dy * i / steps) / 1000))
  }
  edge(w, s, e - w, 0)
  edge(e, s, 0, n - s)
  edge(e, n, w - e, 0)
  edge(w, n, 0, s - n)
  ring.push(ring[0]!)
  if (ring.some((p, i) => i && Math.abs(p[0]! - ring[i - 1]![0]!) > 180)) throw new RangeError('Zone crosses the date line')
  return { type: 'Polygon', coordinates: [ring] }
}

export function harvestAssessment(plan: string, samples: string, asOf: string, review?: string, independent?: string, outcomes?: string) {
  if (outcomes !== undefined && independent === undefined) throw new TypeError('Independent samples required')
  const { survey, ...report } = reviewHarvest(plan, samples, asOf, review)
  const validation = independent === undefined ? undefined : validateHarvest(plan, { ...report, survey }, independent, outcomes)
  return { report: { ...report, validation }, survey, plan, samples, review, independent, outcomes }
}

export async function writeHarvestField(directory: string, assessment: ReturnType<typeof harvestAssessment>) {
  const { report, plan, samples, review, independent, outcomes, survey } = assessment
  const { source, surveySha256, crs, validation } = report
  const layers = [], blind = [], sites = []
  let vertices = 0
  for (const [i, zone] of report.zones.entries()) {
    const geometry = rectangle(zone, crs)
    vertices += geometry.coordinates[0]!.length
    if (vertices > 262144) throw new RangeError('Field map too large')
    const key = { sample: zone.zone, source, surveySha256 }
    const feature = { type: 'Feature', id: zone.zone, geometry }
    blind.push({ ...feature, properties: key })
    const actual = validation?.zones[i]
    const areaM2 = (zone.eastMm - zone.westMm) * (zone.northMm - zone.southMm) / 1e6
    layers.push({ ...feature, properties: {
      ...key, areaM2, asOfUtc: report.asOfUtc, decision: zone.decision, reasons: zone.reasons.join(','),
      sites: zone.samples.length, reviewedUtc: zone.review?.reviewedUtc ?? null, harvestAuthorized: false,
      check: actual?.check ?? null, disposition: actual?.outcome?.disposition ?? null,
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
    { path: 'survey.csv', contents: survey }, { path: 'report.json', contents: JSON.stringify(report) + '\n' },
    { path: 'zones.geojson', contents: collection(layers) }, { path: 'sites.geojson', contents: collection(sites) },
    { path: 'blind/locations.geojson', contents: collection(blind) },
    { path: 'blind/checks.csv', contents: scoutingWorksheet(survey).csv },
  ]
  if (review !== undefined) entries.push({ path: 'review.csv', contents: review })
  if (independent !== undefined && validation) entries.push({ path: 'independent.csv', contents: independent }, { path: 'checks.csv', contents: validation.csv })
  if (outcomes !== undefined) entries.push({ path: 'outcomes.csv', contents: outcomes })
  const files = entries.map(entry => ({ path: entry.path, bytes: Buffer.byteLength(entry.contents), sha256: hash(entry.contents) }))
  const manifest = JSON.stringify({ profile: 'harvest-field-v1', surveySha256, files }) + '\n'
  await writeCompletedArtifact(directory, entries, manifest)
  return { manifestSha256: hash(manifest), zones: layers.length, sites: sites.length }
}
