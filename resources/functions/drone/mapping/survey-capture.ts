import { pestHash } from '../agriculture/pests'
import { readMissionFile } from '../missions/files'
import { prepareStillCorrection } from '../payloads/rectify'
import { parseStrictJson, utf8ByteLengthWithin } from '../shared/browser-files'
import { isPlainRecord } from '../shared/plain-data'
import { importSurveyField, surveyCoordinate } from './field'
import { headingSummary } from './headings'
import { createStillVisitCampaign } from './planner'
import { publishCaptureSchedule, slotDirectory } from './scheduled-capture'
import { idealStation } from './stations'

export function planFieldCaptures(settings: string, field: string, lens: string) {
  if (typeof settings !== 'string' || !utf8ByteLengthWithin(settings, 1024 * 1024)
    || typeof field !== 'string' || !utf8ByteLengthWithin(field, 262144)
    || typeof lens !== 'string' || !utf8ByteLengthWithin(lens, 512 * 1024))
    throw new RangeError('Field capture input exceeds size limit')
  const input = parseStrictJson(settings)
  if (!isPlainRecord(input) || 'calibration' in input || 'heldOut' in input)
    throw new TypeError('Use survey settings without calibration or heldOut')
  prepareStillCorrection(lens, true)
  const camera = parseStrictJson(lens)
  if (!isPlainRecord(camera)) throw new TypeError('Invalid lens calibration')
  const plan = createStillVisitCampaign(importSurveyField({ ...input, ...camera }, field))
  const { eligible, ...summary } = headingSummary(plan)
  if (!eligible || !summary.edgeSamples)
    throw new RangeError('Expected at least two planned views at every field and edge sample')
  const features = []
  let cursor = 0
  for (const [index, batch] of plan.flights.entries()) {
    const flight = index + 1
    let slot = 0
    if (plan.lanes[cursor]?.id !== batch.firstLane) throw new Error('Unexpected flight boundary')
    while (cursor < plan.lanes.length) {
      const lane = plan.lanes[cursor++]!
      if (!lane.estimatedPhotos) throw new Error('Missing camera stations')
      for (let i = 0; i < lane.estimatedPhotos; i++) {
        const [north, east, down] = idealStation(lane, plan.spacingM, i)
        slot++
        features.push({
          type: 'Feature', properties: { flight, slot, directory: slotDirectory(flight, slot),
            lane: lane.id, station: i + 1, evidence: 'planned-only', localNedM: [north, east, down] },
          geometry: { type: 'Point', coordinates: surveyCoordinate(north, east, plan.config.origin) },
        })
      }
      if (lane.id === batch.lastLane) break
    }
    if (plan.lanes[cursor - 1]?.id !== batch.lastLane || slot !== batch.estimatedPhotos)
      throw new Error('Inconsistent camera slot count')
  }
  if (cursor !== plan.lanes.length || features.length !== plan.estimatedPhotos)
    throw new Error('Missing survey lanes or stations')
  const counts = plan.flights.map(row => row.estimatedPhotos)
  const assessment = { evidence: 'planned-only', physicalFlightEnabled: false, cadenceVerified: false,
    physicalStorageVerified: false, georeferencedCaptures: false, settingsSha256: pestHash(settings),
    fieldSha256: pestHash(field), calibrationSha256: pestHash(lens), counts, spacingM: plan.spacingM,
    nominalIntervalMs: Math.floor(1000 * plan.spacingM / plan.config.speedMps), summary }
  const survey = JSON.stringify({ type: 'FeatureCollection', ...assessment, origin: plan.config.origin,
    flights: plan.flights, features }) + '\n'
  return { assessment, survey }
}

export async function prepareFieldCaptures(configPath: string, fieldPath: string, lensPath: string, destination: string) {
  const settings = await readMissionFile(configPath, { preserveBom: true, maxBytes: 262144 })
  const field = await readMissionFile(fieldPath, { preserveBom: true, maxBytes: 262144 })
  const lens = await readMissionFile(lensPath, { preserveBom: true, maxBytes: 512 * 1024 })
  const { assessment, survey } = planFieldCaptures(settings, field, lens)
  const receipt = await publishCaptureSchedule(lens, 1, assessment.counts, destination, survey)
  return { ...receipt, ...assessment }
}
