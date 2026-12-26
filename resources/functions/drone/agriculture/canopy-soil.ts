import type { analyzeCanopy } from './canopy'
import { canopyCompact } from './canopy'
import { parseJsonSafe } from '../shared/browser-files'
import { canopyByteLimit, id, invalid, numeric, record, time } from './canopy-input'
import { digest } from './canopy-digest'
import { soilCentre, soilReading } from './soil-reading'
import { countScouting } from './scouting-counts'

type Report = ReturnType<typeof analyzeCanopy>

function read(text: string, fields: string) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > canopyByteLimit) invalid()
  return record(parseJsonSafe(text, invalid), fields)
}

/** Compare a preselected roster, including non-peak cells, to independent probe readings.
 * Soil classifications apply exclusively at the declared measurement depth and time. */
export function compareCanopySoil(report: Report, plan: string, measurements?: string) {
  const { visit } = report
  const compact = canopyCompact(report)
  const cellCount = compact ? compact.label.length : report.cells.length
  const { westM, southM, width, height, cellSizeM, reference } = visit.grid
  const p = read(plan, 'version evidence visitId crs westM southM width height cellSizeM grower crop approvedAtMs depthMm thresholdPpm maxSkewMs coolBelow warmAbove indices')
  if (p.version !== 1 || p.evidence !== visit.evidence || p.visitId !== visit.visitId
    || reference.horizontalCrs.kind !== 'wgs84-utm' || p.crs !== reference.horizontalCrs.id
    || p.westM !== westM || p.southM !== southM || p.width !== width || p.height !== height || p.cellSizeM !== cellSizeM
    || p.coolBelow !== visit.cool || p.warmAbove !== visit.warm || !Array.isArray(p.indices) || !p.indices.length || p.indices.length > 10000) invalid()
  const approvedAtMs = time(p.approvedAtMs), maxSkewMs = numeric(p.maxSkewMs, 0, 86400000, true)
  const thresholdPpm = numeric(p.thresholdPpm, 1, 999999, true), depthMm = numeric(p.depthMm, 1, 10000, true)
  if (approvedAtMs >= visit.capturedAtMs - visit.clockBoundMs) invalid()
  const planSha256 = digest(plan)
  const planned = new Set(p.indices.map(i => numeric(i, 0, cellCount - 1, true)))
  if (planned.size !== p.indices.length) invalid()
  const grid = { westM, southM, width, height, cellSizeM, depthMm, approvedAtMs }
  function observation(input: unknown) {
    const reading = soilReading(input, grid, planned, { mapErrorM: visit.positionBoundM })
    const { registered, ...item } = reading
    const { measuredAtMs, clockBoundMs, waterPpm, errorPpm } = item
    const skewMs = Math.abs(visit.capturedAtMs - measuredAtMs) + clockBoundMs + visit.clockBoundMs
    const reason = !registered ? 'registration'
      : skewMs > maxSkewMs ? 'time-skew'
        : waterPpm + errorPpm < thresholdPpm ? 'below'
          : waterPpm - errorPpm >= thresholdPpm ? 'at-or-above' : 'threshold-overlap'
    return { ...item, skewMs, reason }
  }
  const readings = new Map<number, ReturnType<typeof observation>>()
  const ids = new Set<string>()
  if (measurements !== undefined) {
    const data = read(measurements, 'version planSha256 visitSha256 readings')
    if (data.version !== 1 || data.planSha256 !== planSha256 || data.visitSha256 !== visit.sourceSha256
      || !Array.isArray(data.readings) || data.readings.length > planned.size) invalid()
    for (const raw of data.readings) {
      const item = observation(raw)
      if (readings.has(item.index) || ids.has(item.readingId)) invalid()
      readings.set(item.index, item)
      ids.add(item.readingId)
    }
  }
  const sites = [...planned].sort((a, b) => a - b).map(index => {
    const reading = readings.get(index) ?? null
    let thermal: 'unknown' | 'flagged' | 'clear'
    if (compact) {
      const code = compact.label[index]!
      const cwsi = compact.cwsi[index]!
      thermal = !code || code === 4 || cwsi < 0 || cwsi > 1 ? 'unknown' : code === 1 ? 'flagged' : 'clear'
    }
    else {
      const cell = report.cells[index]
      thermal = !cell || cell.label === 'uncertain' || cell.outsideReferences ? 'unknown' : cell.label === 'warm' ? 'flagged' : 'clear'
    }
    const soil: 'present' | 'absent' | 'unchecked' = reading?.reason === 'below' ? 'present' : reading?.reason === 'at-or-above' ? 'absent' : 'unchecked'
    return { id: 'cell-' + index, index, ...soilCentre(grid, index), thermal, soil, reading }
  })
  const comparison = countScouting(new Map(sites.map(s => [s.id, s.thermal])), new Map(sites.map(s => [s.id, s.soil])))
  return {
    kind: 'canopy-soil-comparison-v1', planSha256, visitSha256: visit.sourceSha256, evidence: visit.evidence,
    measurementsSha256: measurements === undefined ? null : digest(measurements),
    grower: id(p.grower), crop: id(p.crop), approvedAtMs, depthMm, thresholdPpm, maxSkewMs, sites, comparison,
    status: measurements === undefined ? 'planned' : comparison.comparable === sites.length && comparison.bothGroupsChecked ? 'compared' : 'partial',
    independentSamplingVerified: false, irrigationNeedVerified: false, prescriptionCreated: false,
  }
}
