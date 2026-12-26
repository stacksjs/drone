import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { utmPoint } from '../mapping/utm'
import { sha256Hex } from '../shared/digest'
import type { compareCanopySoil } from './canopy-soil'
import type { analyzeCanopy } from './canopy'
import { canopyByteLimit, canopyCompact } from './canopy'

type Report = ReturnType<typeof analyzeCanopy>
const digest = sha256Hex

// An old repair site and a new thermal peak may share a location. Preserve
// both identities and never attach a ground observation to a later peak.
export async function writeCanopyWalk(directory: string, report: Report, soil?: ReturnType<typeof compareCanopySoil>) {
  const { visit, inspectionPoints, repeat } = report
  const { horizontalCrs } = visit.grid.reference
  const follow = repeat?.maintenance
  const previousSites = follow?.sites ?? []
  if (!inspectionPoints.length && !previousSites.length && !soil) return null
  if (horizontalCrs.kind !== 'wgs84-utm' || inspectionPoints.length + previousSites.length > 10000) throw new RangeError('Unsupported field walk')

  function feature(point: Report['inspectionPoints'][number], source: Report['visit'], phase: 'current' | 'previous',
    outsideReferences: boolean, review: string, trend: string | null) {
    const { peakIndex, label, areaM2, eastM, northM } = point
    const id = phase + '-' + peakIndex
    return {
      type: 'Feature', id, geometry: { type: 'Point', coordinates: utmPoint(horizontalCrs.id, eastM, northM) },
      properties: {
        id, phase, peakIndex, label, areaM2, eastM, northM, utmCrs: horizontalCrs.id,
        visitId: source.visitId, capturedAtMs: source.capturedAtMs, evidence: source.evidence, sourceSha256: source.sourceSha256,
        cellSizeM: source.grid.cellSizeM, registrationBoundM: source.positionBoundM, outsideReferences, review, trend,
      },
    }
  }
  const compact = canopyCompact(report)
  const features = inspectionPoints.map(point => {
    const outside = compact ? (compact.cwsi[point.peakIndex]! < 0 || compact.cwsi[point.peakIndex]! > 1) : report.cells[point.peakIndex]!.outsideReferences
    return feature(point, visit, 'current', outside, outside ? 'check-references' : 'inspect', null)
  })
  if (repeat && follow) {
    for (const site of follow.sites) {
      features.push(feature(site, repeat.previous, 'previous', site.prior.outsideReferences, site.review, site.trend))
    }
  }
  const locations = JSON.stringify({ type: 'FeatureCollection', features }) + '\n'
  const entries = [{ path: 'sites.geojson', contents: locations }]
  if (inspectionPoints.length) {
    // Planned cell centres are not observations. Require every measured field
    // to be filled explicitly, or the row to be removed as unchecked.
    const checks = inspectionPoints.map(({ peakIndex }) => ({
      id: 'current-' + peakIndex, peakIndex, eastM: null, northM: null, positionBoundM: null,
      checkedAtMs: null, clockBoundMs: null, probeId: null, soilWaterFraction: null,
      boundFraction: null, finding: null, action: null,
    }))
    const template = JSON.stringify({ version: 1, evidence: visit.evidence, previousSha256: visit.sourceSha256, checks }, null, 2) + '\n'
    if (Buffer.byteLength(template) > canopyByteLimit) throw new RangeError('Field walk template exceeds maintenance limit')
    entries.push({ path: 'checks.template.json', contents: template })
  }
  if (soil) {
    if (soil.visitSha256 !== visit.sourceSha256) throw new TypeError('Unmatched soil visit')
    const { westM, southM, cellSizeM, width, height } = visit.grid
    const roster = {
      version: 1, evidence: visit.evidence, visitId: visit.visitId, crs: horizontalCrs.id,
      planSha256: soil.planSha256, visitSha256: soil.visitSha256, approvedAtMs: soil.approvedAtMs,
      westM, southM, cellSizeM, width, height, depthMm: soil.depthMm, indices: soil.sites.map(site => site.index),
    }
    const points = soil.sites.map(({ id, index, eastM, northM }) => ({
      type: 'Feature', id, geometry: { type: 'Point', coordinates: utmPoint(horizontalCrs.id, eastM, northM) },
      properties: { id, index, evidence: visit.evidence, depthMm: soil.depthMm, planSha256: soil.planSha256, visitSha256: soil.visitSha256 },
    }))
    const observed = soil.sites.map(({ reading, thermal, soil: result }, i) => {
      const point = points[i]!
      return {
        ...point, geometry: reading ? { type: 'Point', coordinates: utmPoint(horizontalCrs.id, reading.eastM, reading.northM) } : point.geometry,
        properties: {
          ...point.properties, thermal, result, reason: reading?.reason ?? 'not-sampled', location: reading ? 'measured' : 'planned',
          readingId: reading?.readingId ?? null, measuredAtMs: reading?.measuredAtMs ?? null, positionBoundM: reading?.positionBoundM ?? null,
          waterPpm: reading?.waterPpm ?? null, errorPpm: reading?.errorPpm ?? null, thresholdPpm: soil.thresholdPpm,
          irrigationNeedVerified: false,
        },
      }
    })
    const readings = soil.sites.map(({ index }) => ({
      index, readingId: null, probeId: null, calibrationId: null, depthMm: null, eastM: null, northM: null,
      positionBoundM: null, measuredAtMs: null, clockBoundMs: null, waterPpm: null, errorPpm: null,
    }))
    const template = JSON.stringify({ version: 1, planSha256: soil.planSha256, visitSha256: soil.visitSha256, readings }, null, 2) + '\n'
    if (Buffer.byteLength(template) > canopyByteLimit) throw new RangeError('Soil template too large')
    entries.push(
      { path: 'blind/soil-walk.json', contents: JSON.stringify(roster) + '\n' },
      { path: 'blind/locations.geojson', contents: JSON.stringify({ type: 'FeatureCollection', features: points }) + '\n' },
      { path: 'blind/soil.template.json', contents: template },
      { path: 'soil.geojson', contents: JSON.stringify({ type: 'FeatureCollection', features: observed }) + '\n' },
      { path: 'soil.json', contents: JSON.stringify(soil) + '\n' },
    )
  }
  const receipt = {
    kind: 'canopy-field-walk-v1', evidence: visit.evidence, status: report.status, visitSha256: visit.sourceSha256,
    previousSha256: repeat?.previous.sourceSha256 ?? null, maintenanceSha256: follow?.sourceSha256 ?? null,
    soilStatus: soil?.status, soilPlanSha256: soil?.planSha256, soilMeasurementsSha256: soil?.measurementsSha256,
    currentPoints: inspectionPoints.length, previousSites: previousSites.length,
    irrigationNeedVerified: false, prescriptionCreated: false, repairVerified: false,
  }
  const files = entries.map(entry => ({ path: entry.path, bytes: Buffer.byteLength(entry.contents), sha256: digest(entry.contents) }))
  const manifest = JSON.stringify({ ...receipt, files }) + '\n'
  await writeCompletedArtifact(directory, entries, manifest)
  return { ...receipt, manifestSha256: digest(manifest) }
}
