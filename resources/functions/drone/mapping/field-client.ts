import { importSurveyField, surveyFieldPreview } from './field'
import { createSurveyCampaign } from './planner'

export async function planFieldFiles(files: File[]) {
  const field = files.find(f => f.name.endsWith('.geojson'))
  const settings = files.find(f => f.name.endsWith('.json'))
  if (files.length !== 2 || !field || !settings || field.size > 262144 || settings.size > 8 * 1024 * 1024)
    throw new TypeError('Select one .geojson field up to 256 KiB and one .json configuration up to 8 MiB.')
  const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const config = JSON.parse(decode.decode(await settings.arrayBuffer()))
  const plan = createSurveyCampaign(importSurveyField(config, decode.decode(await field.arrayBuffer())))
  const { boundary, holes, calibration } = plan.config
  const north = boundary.map(p => p[0]), east = boundary.map(p => p[1])
  const n = (Math.min(...north) + Math.max(...north)) / 2
  const e = (Math.min(...east) + Math.max(...east)) / 2
  const scale = 288 / Math.max(Math.max(...north) - Math.min(...north), Math.max(...east) - Math.min(...east))
  const point = (p: number[]) => [160 + (p[1]! - e) * scale, 160 - (p[0]! - n) * scale].join(',')
  return {
    outline: [boundary, ...holes].map(r => 'M' + r.map(point).join(' L') + ' Z').join(' '),
    passes: plan.lanes.map(l => 'M' + point(l.fromM) + ' L' + point(l.toM)).join(' '),
    area: plan.areaM2.toFixed(1), camera: calibration.evidence, lanes: plan.lanes.length,
    flights: plan.flights.length, photos: plan.estimatedPhotos, minutes: Math.ceil(plan.estimatedSeconds / 60),
    energy: plan.requiredWh.toFixed(1), samples: plan.coverage.areaSamples, covered: plan.coverage.coveredSamples,
    geojson: JSON.stringify(surveyFieldPreview(plan)),
  }
}

export function laneDownload(text: string) {
  return URL.createObjectURL(new Blob([text], { type: 'application/geo+json' }))
}

export function releaseLanes(url: string) { URL.revokeObjectURL(url) }
