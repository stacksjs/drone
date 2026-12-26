import { parseJsonSafe } from '../shared/browser-files'
import { validateSurfaceReference } from '../volumes/validation'

import { canopyByteLimit, id, invalid, numeric, record, time } from './canopy-input'
import { digest } from './canopy-digest'

export { canopyByteLimit }

function probe(input: unknown) {
  const p = record(input, 'probeId measuredAtMs temperatureK boundK')
  return { probeId: id(p.probeId), at: time(p.measuredAtMs), k: numeric(p.temperatureK, 200, 400), error: numeric(p.boundK, 0, 50) }
}

function parseVisit(text: string) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > canopyByteLimit) invalid()
  const v = record(parseJsonSafe(text, invalid), 'version profile evidence visitId captureId capturedAtMs clockBoundMs maxSkewMs grid registration calibration weather wet dry review rawDn rawSha256 canopyMask maskSha256')
  if (v.version !== 1 || v.profile !== 'planck-f1-no-window-v1' || (v.evidence !== 'synthetic' && v.evidence !== 'operator-imported')) invalid()
  const capturedAtMs = time(v.capturedAtMs), clockBoundMs = numeric(v.clockBoundMs, 0, 60000, true)
  const maxSkewMs = numeric(v.maxSkewMs, 0, 60000, true)
  const g = record(v.grid, 'reference westM southM cellSizeM width height rowOrder')
  const width = numeric(g.width, 1, 4096, true), height = numeric(g.height, 1, 4096, true), size = width * height
  if (size > 327680 || g.rowOrder !== 'north-to-south') invalid()
  const grid = {
    reference: validateSurfaceReference(g.reference), westM: numeric(g.westM, -1e8, 1e8), southM: numeric(g.southM, -1e8, 1e8),
    cellSizeM: numeric(g.cellSizeM, 0.001, 100), width, height, rowOrder: g.rowOrder,
  }
  const registration = record(v.registration, 'reportId captureId maskAtMs errorBoundM')
  if (registration.captureId !== v.captureId) invalid()
  const positionBoundM = numeric(registration.errorBoundM, 0, 100)
  const c = record(v.calibration, 'reportId captureId r bK offsetDn emissivity transmission reflectedK correctedBoundK validMinDn validMaxDn')
  if (c.captureId !== v.captureId) invalid()
  const calibration = {
    reportId: id(c.reportId), r: numeric(c.r, 1, 1e12), b: numeric(c.bK, 1, 1e4), offset: numeric(c.offsetDn, -65535, 65535),
    emissivity: numeric(c.emissivity, 0.01, 1), transmission: numeric(c.transmission, 0.01, 1),
    reflectedK: numeric(c.reflectedK, 200, 400), error: numeric(c.correctedBoundK, 0, 50),
    min: numeric(c.validMinDn, 1, 65534, true), max: numeric(c.validMaxDn, 1, 65534, true),
  }
  if (calibration.min >= calibration.max || calibration.min + calibration.offset <= 0) invalid()
  const w = record(v.weather, 'reportId measuredAtMs airK humidityPercent windMps')
  const weather = { reportId: id(w.reportId), at: time(w.measuredAtMs), airK: numeric(w.airK, 200, 400), humidityPercent: numeric(w.humidityPercent, 0, 100), windMps: numeric(w.windMps, 0, 100) }
  const wet = probe(v.wet), dry = probe(v.dry)
  if (wet.probeId === dry.probeId) invalid()
  const review = record(v.review, 'coolBelow warmAbove')
  const cool = numeric(review.coolBelow, 0, 1), warm = numeric(review.warmAbove, 0, 1)
  if (cool >= warm) invalid()
  if (!Array.isArray(v.rawDn) || !Array.isArray(v.canopyMask) || v.rawDn.length !== size || v.canopyMask.length !== size) invalid()
  const raw = Buffer.alloc(size * 2), mask = new Uint8Array(size)
  for (let i = 0; i < size; i++) {
    raw.writeUInt16LE(numeric(v.rawDn[i], 0, 65535, true), 2 * i)
    mask[i] = numeric(v.canopyMask[i], 0, 2, true)
  }
  if (digest(raw) !== v.rawSha256 || digest(mask) !== v.maskSha256) invalid()
  const times = [capturedAtMs, weather.at, wet.at, dry.at, time(registration.maskAtMs)]
  const skewMs = Math.max(...times) - Math.min(...times) + 2 * clockBoundMs
  const reason = skewMs > maxSkewMs ? 'time-skew'
    : positionBoundM * 2 >= grid.cellSizeM ? 'registration'
    : dry.k - dry.error <= wet.k + wet.error ? 'reference-overlap'
    : weather.windMps >= 4 ? 'wind' : null
  return {
    profile: v.profile, evidence: v.evidence, visitId: id(v.visitId), captureId: id(v.captureId), capturedAtMs, clockBoundMs,
    sourceSha256: digest(text), rawSha256: v.rawSha256, maskSha256: v.maskSha256, grid, positionBoundM,
    registrationId: id(registration.reportId), calibration, weather, wet, dry, cool, warm, skewMs, maxSkewMs, reason, raw, mask,
  }
}
type Visit = ReturnType<typeof parseVisit>

// A single unobstructed atmospheric path. Remove ambient and reflected
// radiance in signal space before converting to surface temperature.
function thermometer(c: Visit['calibration'], airK: number) {
  const signal = (k: number) => c.r / Math.expm1(c.b / k)
  const background = (1 - c.transmission) * signal(airK)
    + c.transmission * (1 - c.emissivity) * signal(c.reflectedK)
  const transEmiss = c.transmission * c.emissivity
  return (dn: number) => {
    if (dn < c.min || dn > c.max) return null
    const emitted = (dn + c.offset - background) / transEmiss
    if (emitted <= 0) return null
    const k = c.b / Math.log1p(c.r / emitted)
    return Number.isFinite(k) && k >= 200 && k <= 400 ? k : null
  }
}

export interface CompactIndices {
  counts: { warm: number, cool: number, between: number, uncertain: number, excluded: number, missingMask: number, invalidSignal: number, unavailable: number }
  supported: number
  tempK: Float64Array
  cwsi: Float64Array
  lower: Float64Array
  upper: Float64Array
  /** 0 = null, 1 = warm, 2 = cool, 3 = between, 4 = uncertain */
  label: Uint8Array
}

interface CompactDelta {
  valid: Uint8Array
  cwsi: Float64Array
  lower: Float64Array
  upper: Float64Array
}

const compactReports = new WeakMap<object, CompactIndices>()
export function canopyCompact(report: object): CompactIndices | undefined {
  return compactReports.get(report)
}

function indicesCompact(visit: Visit): CompactIndices {
  const { wet, dry, calibration, raw, mask, weather } = visit
  const temperature = thermometer(calibration, weather.airK)
  const counts = { warm: 0, cool: 0, between: 0, uncertain: 0, excluded: 0, missingMask: 0, invalidSignal: 0, unavailable: 0 }
  const wLow = wet.k - wet.error, wHigh = wet.k + wet.error
  const dLow = dry.k - dry.error, dHigh = dry.k + dry.error
  const span = dry.k - wet.k
  const dw00 = dLow - wLow, dw01 = dHigh - wLow, dw10 = dLow - wHigh, dw11 = dHigh - wHigh
  const calErr = calibration.error
  const len = mask.length
  const tempK = new Float64Array(len)
  const cwsiArr = new Float64Array(len)
  const lowerArr = new Float64Array(len)
  const upperArr = new Float64Array(len)
  const labelArr = new Uint8Array(len)
  let supported = 0
  for (let i = 0; i < len; i++) {
    const flag = mask[i]!
    if (flag === 0) { counts.excluded++; continue }
    if (flag === 2) { counts.missingMask++; continue }
    if (visit.reason) { counts.unavailable++; continue }
    const k = temperature(raw.readUInt16LE(2 * i))
    if (k === null) { counts.invalidSignal++; continue }
    const cwsi = (k - wet.k) / span
    const kLow = k - calErr, kHigh = k + calErr
    const lower = Math.min((kLow - wLow) / dw00, (kLow - wLow) / dw01, (kLow - wHigh) / dw10, (kLow - wHigh) / dw11)
    const upper = Math.max((kHigh - wLow) / dw00, (kHigh - wLow) / dw01, (kHigh - wHigh) / dw10, (kHigh - wHigh) / dw11)
    const code = lower > visit.warm ? 1 : upper < visit.cool ? 2
      : lower >= visit.cool && upper <= visit.warm ? 3 : 4
    if (code === 1) counts.warm++
    else if (code === 2) counts.cool++
    else if (code === 3) counts.between++
    else counts.uncertain++
    supported++
    tempK[i] = k
    cwsiArr[i] = cwsi
    lowerArr[i] = lower
    upperArr[i] = upper
    labelArr[i] = code
  }
  return { counts, supported, tempK, cwsi: cwsiArr, lower: lowerArr, upper: upperArr, label: labelArr }
}

const labelNames = [null, 'warm', 'cool', 'between', 'uncertain'] as const

function materializeCell(compact: CompactIndices, airK: number, i: number) {
  const code = compact.label[i]!
  if (!code) return null
  const k = compact.tempK[i]!, cwsi = compact.cwsi[i]!
  return {
    temperatureK: k,
    canopyMinusAirK: k - airK,
    cwsi,
    lower: compact.lower[i]!,
    upper: compact.upper[i]!,
    label: labelNames[code]!,
    outsideReferences: cwsi < 0 || cwsi > 1,
  }
}

function materializeCells(compact: CompactIndices, airK: number) {
  const cells = new Array<{ temperatureK: number, canopyMinusAirK: number, cwsi: number, lower: number, upper: number, label: 'warm' | 'cool' | 'between' | 'uncertain', outsideReferences: boolean } | null>(compact.label.length)
  for (let i = 0; i < compact.label.length; i++) cells[i] = materializeCell(compact, airK, i)
  return cells
}

type Cells = ReturnType<typeof materializeCells>

function patchesFromCompact(grid: Visit['grid'], compact: CompactIndices) {
  const { width, height, westM, southM, cellSizeM } = grid
  const { label: labels, cwsi } = compact
  const visited = new Uint8Array(labels.length)
  const groups = []
  for (let first = 0; first < labels.length; first++) {
    const code = labels[first]!
    if (visited[first] || (code !== 1 && code !== 2)) continue
    const queue = [first]
    visited[first] = 1
    let peak = first
    function add(i: number) {
      if (!visited[i] && labels[i] === code) { queue.push(i); visited[i] = 1 }
    }
    for (let j = 0; j < queue.length; j++) {
      const i = queue[j]!, difference = cwsi[i]! - cwsi[peak]!
      if (code === 1 ? difference > 0 : difference < 0) peak = i
      if (i % width > 0) add(i - 1)
      if (i % width < width - 1) add(i + 1)
      if (i >= width) add(i - width)
      if (i + width < labels.length) add(i + width)
    }
    // A centroid can land in an excluded cell. Keep a measured cell as the inspection point.
    groups.push({
      label: code === 1 ? 'warm' as const : 'cool' as const, cells: queue.length, areaM2: queue.length * cellSizeM ** 2, peakIndex: peak,
      eastM: westM + (peak % width + 0.5) * cellSizeM, northM: southM + (height - Math.floor(peak / width) - 0.5) * cellSizeM,
    })
  }
  return groups
}

function identity(visit: Visit) {
  const { raw, mask, ...details } = visit
  return details
}

function materializeDelta(delta: CompactDelta) {
  const out = new Array<{ cwsi: number, lower: number, upper: number } | null>(delta.valid.length)
  for (let i = 0; i < delta.valid.length; i++) {
    out[i] = delta.valid[i] ? { cwsi: delta.cwsi[i]!, lower: delta.lower[i]!, upper: delta.upper[i]! } : null
  }
  return out
}

function maintenanceReview(text: string, previous: Visit, current: Visit, before: CompactIndices, after: CompactIndices, delta: CompactDelta) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > canopyByteLimit) invalid()
  const input = record(parseJsonSafe(text, invalid), 'version evidence previousSha256 checks')
  if (input.version !== 1 || input.evidence !== previous.evidence || input.previousSha256 !== previous.sourceSha256 || !Array.isArray(input.checks)) invalid()
  const points = patchesFromCompact(previous.grid, before)
  if (!points.length || input.checks.length > points.length) invalid()
  const peaks = new Map(points.map(point => [point.peakIndex, point]))
  const ids = new Set<string>()
  const checks = new Map<number, ReturnType<typeof check>>()
  function check(entry: unknown) {
    const item = record(entry, 'id peakIndex eastM northM positionBoundM checkedAtMs clockBoundMs probeId soilWaterFraction boundFraction finding action')
    const key = id(item.id), peakIndex = numeric(item.peakIndex, 0, before.label.length - 1, true)
    const point = peaks.get(peakIndex)
    if (!point) invalid()
    const eastM = numeric(item.eastM, -1e9, 1e9), northM = numeric(item.northM, -1e9, 1e9)
    const positionBoundM = numeric(item.positionBoundM, 0, 100)
    const offset = Math.max(Math.abs(eastM - point.eastM), Math.abs(northM - point.northM))
    if (offset + positionBoundM + previous.positionBoundM >= previous.grid.cellSizeM / 2) invalid()
    const checkedAtMs = time(item.checkedAtMs), clockBoundMs = numeric(item.clockBoundMs, 0, 60000, true)
    if (checkedAtMs - clockBoundMs <= previous.capturedAtMs + previous.clockBoundMs
      || checkedAtMs + clockBoundMs >= current.capturedAtMs - current.clockBoundMs) invalid()
    const soilWaterFraction = numeric(item.soilWaterFraction, 0, 1), boundFraction = numeric(item.boundFraction, 0, 1)
    if (boundFraction > Math.min(soilWaterFraction, 1 - soilWaterFraction)) invalid()
    const { finding, action } = item
    if (finding !== 'leak' && finding !== 'blocked' && finding !== 'no-fault-seen' && finding !== 'inconclusive') invalid()
    if (finding === 'leak' || finding === 'blocked') {
      if (action !== 'repair-reported' && action !== 'repair-pending') invalid()
    }
    else if (action !== 'none') invalid()
    return { id: key, peakIndex, eastM, northM, positionBoundM, checkedAtMs, clockBoundMs, probeId: id(item.probeId), soilWaterFraction, boundFraction, finding, action }
  }
  for (const entry of input.checks) {
    const result = check(entry)
    if (ids.has(result.id) || checks.has(result.peakIndex)) invalid()
    ids.add(result.id)
    checks.set(result.peakIndex, result)
  }
  const sites = points.map(point => {
    const i = point.peakIndex, prior = materializeCell(before, previous.weather.airK, i)!, next = materializeCell(after, current.weather.airK, i), observation = checks.get(i) ?? null
    const paired = delta.valid[i] ? { cwsi: delta.cwsi[i]!, lower: delta.lower[i]!, upper: delta.upper[i]! } : null
    const aligned = observation && Math.max(Math.abs(observation.eastM - point.eastM), Math.abs(observation.northM - point.northM))
      + observation.positionBoundM + current.positionBoundM < current.grid.cellSizeM / 2
    const change = !aligned || !paired || prior.outsideReferences || next?.outsideReferences ? null : paired
    const trend = !change ? 'unavailable' : change.lower > 0 ? 'higher' : change.upper < 0 ? 'lower' : 'unresolved'
    const review = !observation ? 'inspect' : observation.action === 'repair-pending' ? 'repair-pending'
      : observation.finding === 'inconclusive' ? 'reinspect' : !change ? 'repeat-measurement' : 'review-with-grower'
    return { ...point, prior, observation, current: aligned && paired ? next ?? null : null, change, trend, review }
  })
  return {
    sourceSha256: digest(text), checked: checks.size, unchecked: points.length - checks.size,
    pendingRepairs: sites.filter(site => site.review === 'repair-pending').length,
    incomplete: sites.some(site => site.review !== 'review-with-grower'), sites,
  }
}

function changes(current: Visit, after: CompactIndices, previous: Visit, maintenance?: string) {
  if (current.captureId === previous.captureId || current.visitId === previous.visitId || current.evidence !== previous.evidence
    || current.capturedAtMs - current.clockBoundMs <= previous.capturedAtMs + previous.clockBoundMs
    || JSON.stringify(current.grid) !== JSON.stringify(previous.grid) || current.cool !== previous.cool || current.warm !== previous.warm) invalid()
  const before = indicesCompact(previous)
  const aligned = current.positionBoundM + previous.positionBoundM < current.grid.cellSizeM / 2
  const len = after.label.length
  const compactDelta: CompactDelta = {
    valid: new Uint8Array(len),
    cwsi: new Float64Array(len),
    lower: new Float64Array(len),
    upper: new Float64Array(len),
  }
  let comparable = 0
  if (aligned) {
    for (let i = 0; i < len; i++) {
      if (!before.label[i] || !after.label[i]) continue
      comparable++
      compactDelta.valid[i] = 1
      compactDelta.cwsi[i] = after.cwsi[i]! - before.cwsi[i]!
      compactDelta.lower[i] = after.lower[i]! - before.upper[i]!
      compactDelta.upper[i] = after.upper[i]! - before.lower[i]!
    }
  }
  const previousSupported = before.supported
  const maintenanceResult = maintenance === undefined ? undefined : maintenanceReview(maintenance, previous, current, before, after, compactDelta)
  let cachedDelta: ReturnType<typeof materializeDelta> | undefined
  return {
    previous: identity(previous), counts: before.counts, aligned, previousSupported, comparable,
    get delta() {
      cachedDelta ??= materializeDelta(compactDelta)
      return cachedDelta
    },
    ...(maintenanceResult === undefined ? {} : { maintenance: maintenanceResult }),
  }
}

/** Declared, registered thermal tile. No treatment, diagnosis or physical authentication. */
export function analyzeCanopy(text: string, prior?: string, maintenance?: string) {
  if (maintenance !== undefined && prior === undefined) invalid()
  const visit = parseVisit(text)
  const compact = indicesCompact(visit)
  const { counts, supported } = compact
  const inspectionPoints = patchesFromCompact(visit.grid, compact)
  const repeat = prior === undefined ? null : changes(visit, compact, parseVisit(prior), maintenance)
  let outsideReferences = 0
  for (let i = 0; i < compact.label.length; i++) {
    if (compact.label[i] && (compact.cwsi[i]! < 0 || compact.cwsi[i]! > 1)) outsideReferences++
  }
  const status = !supported ? 'unavailable'
    : repeat?.maintenance?.incomplete || outsideReferences || counts.invalidSignal || counts.missingMask || counts.uncertain || (repeat && (repeat.comparable !== supported || repeat.comparable !== repeat.previousSupported)) ? 'partial' : 'computed'
  let cachedCells: Cells | undefined
  const report = {
    version: 1, kind: 'canopy-water-stress-review', status, visit: identity(visit), supported, outsideReferences, counts,
    get cells(): Cells {
      cachedCells ??= materializeCells(compact, visit.weather.airK)
      return cachedCells
    },
    inspectionPoints, repeat, physicalRadiometryVerified: false,
    irrigationNeedVerified: false, repairVerified: false, prescriptionCreated: false,
  }
  compactReports.set(report, compact)
  return report
}
