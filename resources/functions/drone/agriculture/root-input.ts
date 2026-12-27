import { parseJsonSafe, utf8ByteLengthWithin } from '../shared/browser-files'
import { id, numeric, record, time } from './canopy-input'
import { parseSoilWalk } from './soil-client'
import { soilCentre, soilReading } from './soil-reading'

function invalid(): never { throw new TypeError('Invalid root-zone survey') }

function parseBounded(text: string, maxBytes = 4 * 1024 * 1024): unknown {
  if (typeof text !== 'string' || !utf8ByteLengthWithin(text, maxBytes)) invalid()
  return parseJsonSafe(text, invalid)
}

// Thickness in tenths of a millimetre supports 12 inch reference layers.
// Ppm times tenths stays integral through the whole depth profile.
export function rootInputs(text: string, planSha256: string) {
  const p = record(parseBounded(text), 'profile evidence visitId crop stage soilId grower approvedAtMs crs westM southM width height cellSizeM indices maxOffsetM maxAgeMs maxSpanMs depletionLimitPpm layers')
  if (p.profile !== 'root-zone-v1' || !Array.isArray(p.layers) || !p.layers.length || p.layers.length > 12
    || !Array.isArray(p.indices) || !p.indices.length || p.indices.length > 2000 || p.indices.length * p.layers.length > 10000) invalid()
  const visits = p.layers.map(raw => {
    const layer = record(raw, 'thicknessMm depthMm fieldCapacityPpm wiltingPpm')
    return JSON.stringify(['root-zone-v1', planSha256, numeric(layer.depthMm, 1, 10000, true)])
  })
  return { visits, bind: (hashes: string[]) => bindPlan(p, planSha256, hashes) }
}

function bindPlan(p: Record<string, unknown>, planSha256: string, hashes: string[]) {
  if (!Array.isArray(p.layers) || hashes.length !== p.layers.length) invalid()
  let bottom = 0, capacity = 0
  const layers = p.layers.map((raw, i) => {
    const row = record(raw, 'thicknessMm depthMm fieldCapacityPpm wiltingPpm')
    const thickness = numeric(row.thicknessMm, 1, 10000) * 10
    const depthMm = numeric(row.depthMm, 1, 10000, true)
    if (!Number.isSafeInteger(thickness) || depthMm * 10 <= bottom || depthMm * 10 > bottom + thickness) invalid()
    bottom += thickness
    if (bottom > 100000) invalid()
    const fc = numeric(row.fieldCapacityPpm, 1, 1000000, true)
    const wilt = numeric(row.wiltingPpm, 0, fc - 1, true)
    capacity += (fc - wilt) * thickness
    const sheet = {
      version: 1, evidence: p.evidence, visitId: p.visitId, planSha256,
      visitSha256: hashes[i]!,
      crs: p.crs, westM: p.westM, southM: p.southM, width: p.width, height: p.height, cellSizeM: p.cellSizeM,
      approvedAtMs: p.approvedAtMs, depthMm, indices: p.indices,
    }
    return { sheet, walk: parseSoilWalk(sheet), thickness, fc, wilt }
  })
  const { grid, indices, crs, evidence, visitId } = layers[0]!.walk
  const maxOffsetM = numeric(p.maxOffsetM, 0, grid.cellSizeM / 2)
  const maxAgeMs = numeric(p.maxAgeMs, 1, 86400000, true)
  const maxSpanMs = numeric(p.maxSpanMs, 1, maxAgeMs, true)
  const limit = numeric(p.depletionLimitPpm, 1, 1000000, true)
  return {
    planSha256, visitId, evidence, crop: id(p.crop), stage: id(p.stage), soilId: id(p.soilId), grower: id(p.grower),
    grid, indices, crs, layers, maxAgeMs, maxSpanMs, maxOffsetM, capacity, limit,
  }
}

export interface RootTiming {
  startMs: number
  endMs: number
  limitingDepths: number[]
}

// Plan for a new reading strictly after the cutoff. Its latest possible
// time must fit within maxSpanMs of every retained lower clock bound.
// The plan enforces maxSpanMs <= maxAgeMs. Review age separately at return.
function returnVisit(depths: { depthMm: number, reasons: string[] }[], readings: Map<number, ReturnType<typeof soilReading>>[],
  index: number, asOfMs: number, maxSpanMs: number) {
  if (!depths.some(d => d.reasons.length) || depths.some(d => d.reasons.includes('future'))) return null
  const collectDepthsMm: number[] = [], additionalDepthsMm: number[] = []
  let latestUpperBoundMs: number | null = null
  for (const [i, depth] of depths.entries()) {
    if (depth.reasons.length) {
      collectDepthsMm.push(depth.depthMm)
      continue
    }
    const reading = readings[i]!.get(index)!
    const deadline = reading.measuredAtMs - reading.clockBoundMs + maxSpanMs
    if (deadline <= asOfMs) {
      additionalDepthsMm.push(depth.depthMm)
      collectDepthsMm.push(depth.depthMm)
    }
    else if (latestUpperBoundMs === null || deadline < latestUpperBoundMs) latestUpperBoundMs = deadline
  }
  return { collectDepthsMm, additionalDepthsMm, latestUpperBoundMs }
}

export function assessRoots(plan: ReturnType<typeof bindPlan>, checks: Map<number, string>, asOfMs: number) {
  if (time(asOfMs) <= plan.grid.approvedAtMs) invalid()
  const ids = new Set<string>()
  const readings = plan.layers.map(({ walk }) => {
    const rows = new Map<number, ReturnType<typeof soilReading>>()
    const text = checks.get(walk.grid.depthMm)
    if (text === undefined) return rows
    const input = record(parseBounded(text), 'version planSha256 visitSha256 readings')
    const pending = new Set(plan.indices)
    if (input.version !== 1 || input.planSha256 !== plan.planSha256 || input.visitSha256 !== walk.visitSha256
      || !Array.isArray(input.readings) || input.readings.length > pending.size) invalid()
    for (const raw of input.readings) {
      const reading = soilReading(raw, walk.grid, pending, { maxOffsetM: plan.maxOffsetM })
      if (ids.has(reading.readingId)) invalid()
      ids.add(reading.readingId)
      pending.delete(reading.index)
      rows.set(reading.index, reading)
    }
    return rows
  })
  if (checks.size !== plan.layers.filter(l => checks.has(l.walk.grid.depthMm)).length) invalid()
  const threshold = BigInt(plan.capacity) * BigInt(plan.limit)
  const meets = (deficit: number) => BigInt(deficit) * 1000000n >= threshold
  const bounds = (low: number, high: number) => ({ lowMm: low / 1e7, highMm: high / 1e7 })
  const windows = new Map<number, RootTiming>()
  const sites = plan.indices.map(index => {
    const contributions = []
    let low = 0, high = 0, first = Infinity, last = -Infinity
    const depths = plan.layers.map(layer => ({ depthMm: layer.sheet.depthMm, reasons: [] as string[] }))
    const missingDepthsMm: number[] = []
    for (const [i, layer] of plan.layers.entries()) {
      const sample = readings[i]!.get(index)
      if (!sample) {
        missingDepthsMm.push(layer.walk.grid.depthMm)
        depths[i]!.reasons.push('missing')
        continue
      }
      const { waterPpm, errorPpm, measuredAtMs, clockBoundMs } = sample
      if (!sample.registered) depths[i]!.reasons.push('registration')
      if (measuredAtMs + clockBoundMs > asOfMs) depths[i]!.reasons.push('future')
      if (asOfMs - (measuredAtMs - clockBoundMs) > plan.maxAgeMs) depths[i]!.reasons.push('stale')
      first = Math.min(first, measuredAtMs - clockBoundMs)
      last = Math.max(last, measuredAtMs + clockBoundMs)
      const dry = waterPpm - errorPpm, wet = waterPpm + errorPpm
      const deficit = (water: number) => layer.thickness * (layer.fc - Math.max(layer.wilt, Math.min(layer.fc, water)))
      const excess = (water: number) => layer.thickness * Math.max(0, water - layer.fc)
      const minimum = deficit(wet), maximum = deficit(dry)
      low += minimum
      high += maximum
      contributions.push({
        depthMm: layer.sheet.depthMm, thicknessMm: layer.thickness / 10,
        fieldCapacityPpm: layer.fc, wiltingPpm: layer.wilt,
        depletion: bounds(minimum, maximum), excess: bounds(excess(dry), excess(wet)),
      })
    }
    const reasons = new Set(depths.flatMap(depth => depth.reasons))
    if (last - first > plan.maxSpanMs) reasons.add('time-skew')
    else if (!missingDepthsMm.length && !reasons.has('registration')) {
      const limitingDepths = plan.layers.flatMap(({ sheet }, i) => {
        const sample = readings[i]!.get(index)!
        return sample.measuredAtMs - sample.clockBoundMs === first ? [sheet.depthMm] : []
      })
      windows.set(index, { startMs: last, endMs: first + plan.maxAgeMs, limitingDepths })
    }
    const interval = reasons.size ? null : bounds(low, high)
    const decision = !interval ? 'unavailable' : meets(low) ? 'review-irrigation' : meets(high) ? 'recheck' : 'below-trigger'
    for (const depth of depths) {
      if (reasons.has('time-skew') && !depth.reasons.includes('missing')) depth.reasons.push('time-skew')
      if (decision === 'recheck') depth.reasons.push('threshold-overlap')
    }
    const rechecks = depths.filter(depth => depth.reasons.length)
    return { index, rechecks, returnVisit: returnVisit(depths, readings, index, asOfMs, plan.maxSpanMs),
      ...soilCentre(plan.grid, index), decision, interval,
      contributions: interval ? contributions : null, reasons: [...reasons], missingDepthsMm }
  })
  const comparison = {
    asOfMs, availableCapacityMm: plan.capacity / 1e7, triggerMm: Number(threshold) / 1e13, sites,
    review: sites.filter(s => s.decision === 'review-irrigation').length,
    unresolved: sites.filter(s => s.decision === 'unavailable' || s.decision === 'recheck').length,
    irrigationNeedVerified: false, prescriptionCreated: false,
  }
  return { comparison, readings, windows }
}
