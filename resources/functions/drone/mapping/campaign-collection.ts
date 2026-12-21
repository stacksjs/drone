import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import type { CompletedArtifactEntry } from '../../artifacts/completed-directory'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import type { SurveyCapture } from './types'
import { campaignMap } from './campaign-map'
import { createSurveyCampaign } from './planner'
import { simulateSurvey } from './runtime'
import { footprintCoverage, surveyDatasetLimits, surveyQuality } from './quality'
import { encodeSurveyDataset } from './export'

function digest(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

/** Run complete raw-camera flights in order. Each flight has its own
 * monotonic clock. Never join traces or extrapolate across a pack change. */
export async function collectSurveyCampaign(config: unknown, seconds: number, readoutUs?: number, output?: string) {
  const campaign = createSurveyCampaign(config)
  for (const [i, flight] of campaign.flights.entries()) {
    if (flight.ownedSimulator.blockers.length)
      throw new RangeError(`Sortie ${i + 1} simulator blockers: ${flight.ownedSimulator.blockers.join(', ')}`)
  }
  const { width, height } = campaign.config.calibration.output
  const limit = Math.min(surveyDatasetLimits.images, Math.floor(surveyDatasetLimits.rawBytes / (width * height * 4)))
  if (campaign.estimatedPhotos > limit) throw new RangeError('Campaign exceeds combined image budget')
  const footprints: Pick<SurveyCapture, 'footprintM'>[] = []
  const map = campaignMap(campaign.config)
  const entries: CompletedArtifactEntry[] = []
  const flights = []
  let geo = 'EPSG:4326\n', metadataBytes = 0, imageBytes = 0
  for (let number = 1; number <= campaign.flights.length; number++) {
    const run = simulateSurvey({ config: campaign.config, sortie: number, seconds, readoutUs })
    if (footprints.length + run.captures.length > limit) throw new RangeError('Campaign exceeds combined image budget')
    for (const capture of run.captures) footprints.push({ footprintM: capture.footprintM })
    const data = output === undefined ? undefined : await encodeSurveyDataset(run)
    const quality = data?.quality ?? surveyQuality(run)
    map.add(run)
    let evidence
    if (data) {
      const path = `flights/${number}.json`
      metadataBytes += Buffer.byteLength(data.manifestJson) + Buffer.byteLength(data.qualityJson)
      if (metadataBytes > surveyDatasetLimits.metadataBytes) throw new RangeError('Campaign exceeds combined metadata budget')
      for (const image of data.encoded) {
        imageBytes += image.bytes.length
        if (imageBytes > surveyDatasetLimits.rawBytes) throw new RangeError('Campaign exceeds combined PNG budget')
        entries.push({ path: 'images/' + image.filename, contents: image.bytes })
      }
      geo += data.geo.slice(data.geo.indexOf('\n') + 1)
      entries.push({ path, contents: data.manifestJson }, { path: `flights/${number}-quality.json`, contents: data.qualityJson })
      evidence = { path, sha256: digest(data.manifestJson), qualitySha256: digest(data.qualityJson) }
    }
    flights.push({
      ...run.plan.sortie!, status: run.status, reason: run.reason, boardNeutral: run.boardNeutral,
      captures: run.captures.length, requiredWh: run.plan.requiredWh, lanes: quality.observed.lanes, issues: quality.issues, evidence,
      mapAfterFlight: map.summary(),
    })
    if (run.status !== 'completed' || !run.boardNeutral) break
  }
  const complete = flights.length === campaign.flights.length && flights.every(f => f.status === 'completed' && f.boardNeutral)
  const report = {
    version: 1, evidence: 'owned-mapping-campaign-simulation', physicalFlightEnabled: false,
    reconstructionPerformed: false, physicalAccuracyVerified: false, flightsCompleted: complete,
    plannedFlights: campaign.flights.length, flights, captures: footprints.length,
    coverage: footprintCoverage(campaign.config, footprints),
  }
  if (output === undefined) return { ...report, map: map.summary() }
  const preview = await map.exportMap(complete)
  entries.push(...preview.entries)
  entries.push({ path: 'geo.txt', contents: geo }, { path: 'README.txt', contents: [
    'Synthetic camera collection. Each flight has a separate clock and fresh pack.',
    'Open map.svg in a browser to select a photo. Keep the images directory beside it.',
    'map.png is north up. map.pgw locates pixel centres in local east and north metres.',
    'map.csv records zero-based pixel addresses. The nearest projected camera supplies each colour.',
    'map-gaps.geojson marks unseen and single-view sample centres. Synthetic WGS84 points are for review only.',
    'In map.svg orange means unseen, yellow means one view and gray marks excluded cells.',
    'Projection uses the estimated midpoint pose on the declared plane, without rolling shutter correction.',
    'Read manifest.json for attempted flights and sampled coverage over the field.',
    'Flight records and quality reports are in flights/. Hashes are unsigned.',
    'geo.txt lists PNG names, longitude, latitude and ellipsoidal height in metres.',
    'Completion of the flight sequence cannot establish coverage or physical accuracy.',
    '',
  ].join('\n') })
  const manifest = JSON.stringify({ ...report, map: preview.report, geoSha256: digest(geo) }, null, 2) + '\n'
  const dataset = await writeCompletedArtifact(output, entries, manifest, { directories: ['images'] })
  return { ...report, map: preview.report, dataset: { ...dataset, manifestSha256: digest(manifest) } }
}
