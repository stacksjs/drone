import { createHash } from 'node:crypto'
import { validateSurfaceReference } from '../volumes/validation'

export const canopyByteLimit = 4 * 1024 * 1024
function invalid(): never { throw new TypeError('Invalid canopy evidence') }
function digest(input: string | Uint8Array) { return createHash('sha256').update(input).digest('hex') }
function record(input: unknown, fields: string): Record<string, unknown> {
  const names = fields.split(' ')
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== names.length || names.some(key => !Object.hasOwn(input, key))) invalid()
  return input as Record<string, unknown>
}
function numeric(value: unknown, low: number, high: number, integer = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high || (integer && !Number.isSafeInteger(value))) invalid()
  return value
}
function id(value: unknown) {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(value)) invalid()
  return value
}
function time(value: unknown) { return numeric(value, 0, 8640000000000000, true) }
function probe(input: unknown) {
  const p = record(input, 'probeId measuredAtMs temperatureK boundK')
  return { probeId: id(p.probeId), at: time(p.measuredAtMs), k: numeric(p.temperatureK, 200, 400), error: numeric(p.boundK, 0, 50) }
}

function parseVisit(text: string) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > canopyByteLimit) invalid()
  const v = record(JSON.parse(text), 'version profile evidence visitId captureId capturedAtMs clockBoundMs maxSkewMs grid registration calibration weather wet dry review rawDn rawSha256 canopyMask maskSha256')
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
  return (dn: number) => {
    if (dn < c.min || dn > c.max) return null
    const emitted = (dn + c.offset - background) / (c.transmission * c.emissivity)
    if (emitted <= 0) return null
    const k = c.b / Math.log1p(c.r / emitted)
    return Number.isFinite(k) && k >= 200 && k <= 400 ? k : null
  }
}

function indices(visit: Visit) {
  const { wet, dry, calibration, raw, mask, weather } = visit
  const temperature = thermometer(calibration, weather.airK)
  const counts = { warm: 0, cool: 0, between: 0, uncertain: 0, excluded: 0, missingMask: 0, invalidSignal: 0, unavailable: 0 }
  const cells = Array.from(mask, (flag, i) => {
    if (flag === 0) { counts.excluded++; return null }
    if (flag === 2) { counts.missingMask++; return null }
    if (visit.reason) { counts.unavailable++; return null }
    const k = temperature(raw.readUInt16LE(2 * i))
    if (k === null) { counts.invalidSignal++; return null }
    const cwsi = (k - wet.k) / (dry.k - wet.k)
    // For a strictly positive span the extrema occur at interval corners,
    // including when the target is cooler or warmer than both references.
    let lower = Infinity, upper = -Infinity
    for (const w of [wet.k - wet.error, wet.k + wet.error]) {
      for (const d of [dry.k - dry.error, dry.k + dry.error]) {
        lower = Math.min(lower, (k - calibration.error - w) / (d - w))
        upper = Math.max(upper, (k + calibration.error - w) / (d - w))
      }
    }
    const label = lower > visit.warm ? 'warm' : upper < visit.cool ? 'cool'
      : lower >= visit.cool && upper <= visit.warm ? 'between' : 'uncertain'
    counts[label]++
    return { temperatureK: k, canopyMinusAirK: k - weather.airK, cwsi, lower, upper, label, outsideReferences: cwsi < 0 || cwsi > 1 }
  })
  return { cells, counts }
}

type Cells = ReturnType<typeof indices>['cells']

function patches(grid: Visit['grid'], cells: Cells) {
  const { width, height, westM, southM, cellSizeM } = grid
  const visited = new Uint8Array(cells.length)
  const groups = []
  for (let first = 0; first < cells.length; first++) {
    const label = cells[first]?.label
    if (visited[first] || (label !== 'warm' && label !== 'cool')) continue
    const queue = [first]
    visited[first] = 1
    let peak = first
    function add(i: number) {
      if (!visited[i] && cells[i]?.label === label) { queue.push(i); visited[i] = 1 }
    }
    for (let j = 0; j < queue.length; j++) {
      const i = queue[j]!, difference = cells[i]!.cwsi - cells[peak]!.cwsi
      if (label === 'warm' ? difference > 0 : difference < 0) peak = i
      if (i % width > 0) add(i - 1)
      if (i % width < width - 1) add(i + 1)
      if (i >= width) add(i - width)
      if (i + width < cells.length) add(i + width)
    }
    // A centroid can land in an excluded cell. Keep a measured cell as the inspection point.
    groups.push({
      label, cells: queue.length, areaM2: queue.length * cellSizeM ** 2, peakIndex: peak,
      eastM: westM + (peak % width + 0.5) * cellSizeM, northM: southM + (height - Math.floor(peak / width) - 0.5) * cellSizeM,
    })
  }
  return groups
}

function identity(visit: Visit) {
  const { raw, mask, ...details } = visit
  return details
}

function maintenanceReview(text: string, previous: Visit, current: Visit, before: Cells, cells: Cells, delta: ({ cwsi: number, lower: number, upper: number } | null)[]) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > canopyByteLimit) invalid()
  const input = record(JSON.parse(text), 'version evidence previousSha256 checks')
  if (input.version !== 1 || input.evidence !== previous.evidence || input.previousSha256 !== previous.sourceSha256 || !Array.isArray(input.checks)) invalid()
  const points = patches(previous.grid, before)
  if (!points.length || input.checks.length > points.length) invalid()
  const peaks = new Map(points.map(point => [point.peakIndex, point]))
  const ids = new Set<string>()
  const checks = new Map<number, ReturnType<typeof check>>()
  function check(entry: unknown) {
    const item = record(entry, 'id peakIndex eastM northM positionBoundM checkedAtMs clockBoundMs probeId soilWaterFraction boundFraction finding action')
    const key = id(item.id), peakIndex = numeric(item.peakIndex, 0, before.length - 1, true)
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
    const i = point.peakIndex, prior = before[i]!, next = cells[i], observation = checks.get(i) ?? null
    const paired = delta[i]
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

function changes(current: Visit, cells: Cells, previous: Visit, maintenance?: string) {
  if (current.captureId === previous.captureId || current.visitId === previous.visitId || current.evidence !== previous.evidence
    || current.capturedAtMs - current.clockBoundMs <= previous.capturedAtMs + previous.clockBoundMs
    || JSON.stringify(current.grid) !== JSON.stringify(previous.grid) || current.cool !== previous.cool || current.warm !== previous.warm) invalid()
  const before = indices(previous)
  const aligned = current.positionBoundM + previous.positionBoundM < current.grid.cellSizeM / 2
  let comparable = 0
  const delta = cells.map((cell, i) => {
    const past = before.cells[i]
    if (!aligned || !past || !cell) return null
    comparable++
    return { cwsi: cell.cwsi - past.cwsi, lower: cell.lower - past.upper, upper: cell.upper - past.lower }
  })
  const previousSupported = before.cells.reduce((n, cell) => n + (cell ? 1 : 0), 0)
  return {
    previous: identity(previous), counts: before.counts, aligned, previousSupported, comparable, delta,
    ...(maintenance === undefined ? {} : { maintenance: maintenanceReview(maintenance, previous, current, before.cells, cells, delta) }),
  }
}

/** Declared, registered thermal tile. No treatment, diagnosis or physical authentication. */
export function analyzeCanopy(text: string, prior?: string, maintenance?: string) {
  if (maintenance !== undefined && prior === undefined) invalid()
  const visit = parseVisit(text)
  const { cells, counts } = indices(visit)
  const repeat = prior === undefined ? null : changes(visit, cells, parseVisit(prior), maintenance)
  const supported = counts.warm + counts.cool + counts.between + counts.uncertain
  const outsideReferences = cells.reduce((total, cell) => total + (cell?.outsideReferences ? 1 : 0), 0)
  const status = !supported ? 'unavailable'
    : repeat?.maintenance?.incomplete || outsideReferences || counts.invalidSignal || counts.missingMask || counts.uncertain || (repeat && (repeat.comparable !== supported || repeat.comparable !== repeat.previousSupported)) ? 'partial' : 'computed'
  return {
    version: 1, kind: 'canopy-water-stress-review', status, visit: identity(visit), supported, outsideReferences, counts, cells,
    inspectionPoints: patches(visit.grid, cells), repeat, physicalRadiometryVerified: false,
    irrigationNeedVerified: false, repairVerified: false, prescriptionCreated: false,
  }
}
