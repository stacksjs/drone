import { Buffer } from 'node:buffer'
import type { CompletedArtifactEntry } from '../../artifacts/completed-directory'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { sha256Hex } from '../shared/digest'
import { collectGarbageIfAvailable } from '../shared/gc'
import type { SurveyCapture } from './types'
import type { SimulatedFlightObservation } from './simulated-visit'
import { simulatedVisit, visitInventory } from './simulated-visit'
import { campaignMap } from './campaign-map'
import { combinedCaptureLimit, SurveyCollectionLimit } from './capture-limits'
import { createSurveyCampaign } from './planner'
import { simulateSurvey } from './runtime'
import { footprintCoverage, surveyDatasetLimits } from './quality'
import { encodeSurveyDataset } from './export'

const digest = sha256Hex

/** Run complete raw-camera flights in order. Each flight has its own
 * monotonic clock. Never join traces or extrapolate across a pack change. */
export async function collectSurveyCampaign(config: unknown, seconds: number, readoutUs?: number, output?: string, packs?: unknown) {
  const campaign = createSurveyCampaign(config)
  const inventory = packs === undefined ? undefined : visitInventory(campaign, packs)
  const observations: SimulatedFlightObservation[] = []
  for (const [i, flight] of campaign.flights.entries()) {
    if (flight.ownedSimulator.blockers.length)
      throw new RangeError(`Sortie ${i + 1} simulator blockers: ${flight.ownedSimulator.blockers.join(', ')}`)
  }
  const limit = combinedCaptureLimit(campaign.config.calibration.output)
  if (campaign.estimatedPhotos > limit) throw new SurveyCollectionLimit('images', campaign.estimatedPhotos, limit, 'Campaign exceeds combined image budget')
  const footprints: Pick<SurveyCapture, 'footprintM'>[] = []
  const map = campaignMap(campaign.config)
  const entries: CompletedArtifactEntry[] = []
  const flights = []
  let geo = 'EPSG:4326\n', metadataBytes = 0, imageBytes = 0
  for (let number = 1; number <= campaign.flights.length; number++) {
    const run = simulateSurvey({ config: campaign.config, sortie: number, seconds, readoutUs })
    if (footprints.length + run.captures.length > limit) throw new SurveyCollectionLimit('images', footprints.length + run.captures.length, limit, 'Campaign exceeds combined image budget')
    for (const capture of run.captures) footprints.push({ footprintM: capture.footprintM })
    // Rehearsal and export must reject the same campaign. Encode one flight
    // at a time even when no files will be retained.
    const data = await encodeSurveyDataset(run)
    const { quality } = data
    if (inventory) observations.push({ endMs: run.trace.rows.at(-1)!.observation.nowMs, observed: quality.observed })
    metadataBytes += Buffer.byteLength(data.manifestJson) + Buffer.byteLength(data.qualityJson)
    if (metadataBytes > surveyDatasetLimits.metadataBytes)
      throw new SurveyCollectionLimit('metadata', metadataBytes, surveyDatasetLimits.metadataBytes,
        `Campaign exceeds combined metadata budget at flight ${number} (${metadataBytes} > ${surveyDatasetLimits.metadataBytes} bytes)`)
    imageBytes += data.encoded.reduce((sum, image) => sum + image.bytes.length, 0)
    if (imageBytes > surveyDatasetLimits.rawBytes)
      throw new SurveyCollectionLimit('png', imageBytes, surveyDatasetLimits.rawBytes,
        `Campaign exceeds combined PNG budget at flight ${number} (${imageBytes} > ${surveyDatasetLimits.rawBytes} bytes)`)
    map.add(run)
    let evidence
    if (output !== undefined) {
      const path = `flights/${number}.json`
      for (const image of data.encoded) {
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
    collectGarbageIfAvailable()
  }
  const complete = flights.length === campaign.flights.length && flights.every(f => f.status === 'completed' && f.boardNeutral)
  const coverage = footprintCoverage(campaign.config, footprints)
  const report = {
    version: 1, evidence: 'owned-mapping-campaign-simulation', physicalFlightEnabled: false,
    reconstructionPerformed: false, physicalAccuracyVerified: false, flightsCompleted: complete,
    plannedFlights: campaign.flights.length, flights, captures: footprints.length,
    flightMetadataBytes: metadataBytes, photoPngBytes: imageBytes,
    coverage,
    ...(inventory && { visit: simulatedVisit(campaign, inventory, complete, observations, map.summary(), coverage) }),
  }
  if (output === undefined) return { ...report, map: map.summary() }
  const preview = await map.exportMap(complete)
  entries.push(...preview.entries)
  entries.push({ path: 'geo.txt', contents: geo }, { path: 'README.txt', contents: [
    'Synthetic camera collection. Each flight has a separate clock and fresh pack.',
    'Open map.svg in a browser to select a photo. Keep the images directory beside it.',
    'map.png is north up. map.pgw locates pixel centres in local east and north metres.',
    'Grid centres on the outer boundary count. Centres on or inside hole boundaries are excluded.',
    'map.csv records zero-based pixel addresses. The nearest projected camera supplies each colour.',
    'map-gaps.geojson marks unseen and single-view sample centres. Synthetic WGS84 points are for review only.',
    'map-edges.geojson records all sampled edges. Ring 0 is the outer boundary. Other rings are holes.',
    'Dots mark edge samples with zero or one view. Check both layers even after all flights finish.',
    'In map.svg orange means unseen, yellow means one view and gray marks excluded cells.',
    'Projection uses the estimated midpoint pose on the declared plane, without rolling shutter correction.',
    'Read manifest.json for attempted flights and sampled coverage over the field.',
    'Flight records and quality reports are in flights/. Hashes are unsigned.',
    'geo.txt lists PNG names, longitude, latitude and ellipsoidal height in metres.',
    'Completion of the flight sequence cannot establish coverage or physical accuracy.',
    '',
  ].join('\n') })
  const manifest = JSON.stringify({ ...report, map: preview.report, geoSha256: digest(geo) }, null, 2) + '\n'
  const dataset = await writeCompletedArtifact(output, entries, manifest, { directories: ['images'], owned: true })
  return { ...report, map: preview.report, dataset: { ...dataset, manifestSha256: digest(manifest) } }
}
