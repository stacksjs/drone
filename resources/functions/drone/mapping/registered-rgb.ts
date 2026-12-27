import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, opendir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { createImageData, encode } from 'ts-images'
import type { ArchivePhoto, CompletedArtifactEntry } from '../../artifacts/completed-directory'
import { completedArtifactLimits, photoArchiveLimits, writeCompletedArtifact, writePhotoArchive } from '../../artifacts/completed-directory'
import { greenSample } from '../agriculture/green'
import { id, int, record } from '../agriculture/patrol-input'
import { pestHash, pestLimit, pestRoute } from '../agriculture/pests'
import { readMissionFile } from '../missions/files'
import { maxSupportedUtcMs, parseJsonSafe } from '../shared/browser-files'
import { collectGarbageIfAvailable } from '../shared/gc'
import { isPlainRecord } from '../shared/plain-data'
import { prepareArchivedRegistration } from './archive-registration'
import { registeredGeoTiff } from './geotiff'
import type { EarlierMarks } from './joins'
import { addEarlierMarks, joinMarks, reviewJoins } from './joins'
import { fullStill } from '../payloads/types'
import { prepareStillRegistration, stillIds } from './still-registration'
import { prepareSeriesRegistration, seriesIds } from './series-registration'
import { campaignCheckpoints } from './registration'
import { campaignPhotos, readBytes } from './photo'

function invalid(): never { throw new TypeError('Invalid registered RGB campaign') }
const MiB = 1024 * 1024
export const missingColour = -32768 // outside the sum of up to 16 8-bit excess green measurements

type Plan = ReturnType<typeof pestRoute>
function grid(plan: Plan) {
  const width = plan.width * plan.samplesPerSide, height = plan.height * plan.samplesPerSide
  const pitch = plan.cellMm / plan.samplesPerSide
  const world = [pitch / 1000, 0, 0, -pitch / 1000, (plan.westMm + pitch / 2) / 1000, (plan.northMm - pitch / 2) / 1000].join('\n') + '\n'
  return { width, height, pitch, world }
}

interface FrameEvidence {
  captureId: string
  triggerId: string
  capturedAtMs: number
  imageSha256: string
  origin?: unknown
  width: number
  height: number
  maxControl: number
  residuals: { id: string, errorMm: number, boundMm: number }[]
}

interface Selection { visitId: string, column: number, row: number }
interface PixelSource { frame: FrameEvidence, x: number, y: number, bytes: Uint8Array }

// Only the winning photo contributes. Do not count a projected pixel twice
// within a scouting cell, even when the two grid points are in different rows.
export function checkSampleSupport(plan: Plan, sources: Uint8Array | Uint16Array, positions: Uint32Array, pixels: Buffer) {
  const n = plan.samplesPerSide, width = plan.width * n
  const seen = new Set<number>(), cells: number[] = []
  for (let cell = 0; cell < plan.width * plan.height; cell++) {
    const start = Math.floor(cell / plan.width) * n * width + cell % plan.width * n
    seen.clear()
    let reused = false
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const i = start + y * width + x
      if (!sources[i]) continue
      // Each position is a flattened image coordinate. The image index is
      // bounded by 640, so this composite key is an exact JS integer.
      const key = sources[i]! * 2 ** 32 + positions[i]!
      if (seen.has(key)) {
        pixels[4 * i + 3] = 0
        reused = true
      }
      seen.add(key)
    }
    if (reused) cells.push(cell)
  }
  return cells
}

// Registration coordinates describe pixel edges. Linearly weight the nearest
// pixel centres on both axes. Never fill a gap or borrow from another photo.
export function weightedGreen(data: Uint8Array, width: number, channels: number, u: number, v: number) {
  const x = u - 0.5, y = v - 0.5
  const right = Math.ceil(x), bottom = Math.ceil(y)
  if (x < 0 || y < 0 || right >= width || bottom >= data.length / (channels * width)) return NaN
  let value = 0
  for (let row = Math.floor(y); row <= bottom; row++) {
    for (let column = Math.floor(x); column <= right; column++) {
      const offset = (row * width + column) * channels
      const r = data[offset]!, g = data[offset + 1]!, b = data[offset + 2]!
      if ((channels === 4 && data[offset + 3] !== 255) || greenSample(r, g, b, 0) < 0) return NaN
      value += (2 * g - r - b) * (1 - Math.abs(column - x)) * (1 - Math.abs(row - y))
    }
  }
  return value
}

// All centres in this candidate cell have valid, unclipped channels.
// Intersect possible latest / baseline ratios with half a digital unit
// of rounding uncertainty at BOTH endpoints. A shared factor is ambiguous.
function brightnessFit(before: Buffer, after: Buffer, start: number, width: number, side: number, threshold: number) {
  let low = 0, high = Infinity, darkest = Infinity
  let allFit = true, ambiguousLosses = 0
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const offset = 4 * (start + y * width + x)
    let localLow = 0, localHigh = Infinity
    for (let channel = offset; channel < offset + 3; channel++) {
      const a = 2 * before[channel]!, b = 2 * after[channel]!
      localLow = Math.max(localLow, (b - 1) / (a + 1))
      localHigh = Math.min(localHigh, (b + 1) / (a - 1))
    }
    if (localLow > localHigh) {
      allFit = false
      continue
    }
    if (greenSample(before[offset]!, before[offset + 1]!, before[offset + 2]!, threshold) === 1
      && greenSample(after[offset]!, after[offset + 1]!, after[offset + 2]!, threshold) === 0) ambiguousLosses++
    // A shared gain may fail even when each centre separately fits a shadow.
    // Keep checking every centre before accepting either explanation.
    low = Math.max(low, localLow)
    high = Math.min(high, localHigh)
    darkest = Math.min(darkest, localLow)
  }
  return { fit: !allFit ? null : low <= high ? 'uniform' as const : 'varying' as const, ambiguousLosses, darkest }
}

// Midpoints of a second, finer grid. A row pattern can alias with the
// centre AND both quarter readings when the route repeats its spacing.
export const fineOffsets = [-3 / 8, -1 / 8, 1 / 8, 3 / 8] as const

// Within each half of a sample tile, cycle through n midpoints. Vary
// east offsets by row and north offsets by column, so a row or column
// of crops cannot repeatedly land at just one phase of the fixed grid.
export function staggerOffsets(side: number, pitch: number) {
  return Array.from({ length: side }, (_, i) => {
    const phase = (i + .5) / (2 * side)
    return [(phase - .5) * pitch, phase * pitch] as const
  })
}

// The four quadrants check the direction of colour change independently of
// the centre threshold. They never add votes to the original cover grid.
export function colourSupport(plan: Plan, pixels: Buffer, quarters: Int16Array, interpolated: Float64Array, fine: Int16Array, shifted: Int16Array,
  baseline?: { pixels: Buffer, cover: Int32Array, colour: Float64Array, weighted: Float64Array, dense: Float64Array, staggered: Float64Array }) {
  const n = plan.samplesPerSide, width = plan.width * n
  const cover = new Int32Array(plan.width * plan.height), colour = new Float64Array(cover.length)
  const weighted = new Float64Array(cover.length), dense = new Float64Array(cover.length)
  const staggered = new Float64Array(cover.length)
  const withheld: number[] = []
  const gainAmbiguous = new Map<number, 'uniform' | 'varying'>()
  const partialGain = new Map<number, { ambiguousLosses: number, remainingNetLoss: number, requiredLoss: number }>()
  const concealed: number[] = []
  function withhold(cell: number, start: number) {
    withheld.push(cell)
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++)
      pixels[4 * (start + y * width + x) + 3] = 0
  }
  for (let cell = 0; cell < cover.length; cell++) {
    const start = Math.floor(cell / plan.width) * n * width + cell % plan.width * n
    let votes = 0, sum = 0, weightedSum = 0
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const i = start + y * width + x, offset = 4 * i
      const sample = greenSample(pixels[offset]!, pixels[offset + 1]!, pixels[offset + 2]!, plan.excessGreenDn)
      if (!pixels[offset + 3] || sample < 0) votes = -1
      else if (votes >= 0) votes += sample
      sum += quarters[i] === missingColour ? NaN : quarters[i]!
      weightedSum += interpolated[i]!
      staggered[cell]! += shifted[i] === missingColour ? NaN : shifted[i]!
      dense[cell]! += fine[i] === missingColour ? NaN : fine[i]!
    }
    cover[cell] = votes
    colour[cell] = sum
    weighted[cell] = weightedSum
    if (!baseline || votes < 0 || baseline.cover[cell]! < 0) continue
    // Nearest-integer channel rounding alone can change 2G-R-B by up to
    // two units per visit. Missing, clipped or inconclusive samples fail closed.
    // Round the two fractional totals against claiming a decline.
    const margin = 4 * (4 * n * n)
    // Rows can fall on the centres of one visit and between those of the next. The centres
    // then invent a loss or hide one. A loss that covers this share of a cell also takes this
    // share of its colour, so all four totals must agree before a cell is flagged or cleared.
    const least = plan.excessGreenDn * 4 * n * n
    const fell = (before: number, after: number, scale: number) => {
      if (!(before > 0)) return false
      const loss = (before - after - scale * margin) * 10000
      return loss >= plan.minLossBp * scale * least && loss >= plan.minLossBp * before
    }
    const colourFell = fell(baseline.colour[cell]!, sum, 1) && fell(baseline.staggered[cell]!, staggered[cell]!, 1)
      && fell(baseline.dense[cell]!, dense[cell]!, 4) && fell(Math.floor(baseline.weighted[cell]!), Math.ceil(weightedSum), 1)
    const { fit, ambiguousLosses, darkest } = brightnessFit(baseline.pixels, pixels, start, width, n, plan.excessGreenDn)
    if ((baseline.cover[cell]! - votes) * 10000 < plan.minLossBp * n * n) {
      // Centres on bare soil fit an unchanged factor. That cannot explain colour lost
      // between them, so the darkest factor at any centre must also reach the total.
      if (!colourFell || (fit && baseline.dense[cell]! > 0 && dense[cell]! + 4 * margin >= darkest * baseline.dense[cell]!)) continue
      concealed.push(cell)
      withhold(cell, start)
      continue
    }
    // Remove only losses that local light could explain. Keep all gains
    // and the original denominator, even when a single pixel changes hue.
    const remainingNetLoss = baseline.cover[cell]! - votes - ambiguousLosses
    const requiredLoss = Math.ceil(plan.minLossBp * n * n / 10000)
    if (fit) gainAmbiguous.set(cell, fit)
    else if (remainingNetLoss < requiredLoss) partialGain.set(cell, { ambiguousLosses, remainingNetLoss, requiredLoss })
    else if (colourFell) continue
    withhold(cell, start)
  }
  return { pixels, cover, colour, weighted, dense, staggered, withheld, gainAmbiguous, partialGain, concealed }
}

// Collect after winner selection and repeated-pixel checks, before the
// colour support gate marks the whole cell unavailable for scouting.
function cellSources(plan: Plan, cell: number, visitId: string, evidence: FrameEvidence[],
  sources: Uint8Array | Uint16Array, positions: Uint32Array, counts: Uint8Array | Uint16Array, pixels: Buffer) {
  const side = plan.samplesPerSide
  const used = new Set<FrameEvidence>()
  const points = Array.from({ length: side * side }, (_, index) => {
    const column = cell % plan.width * side + index % side
    const row = Math.floor(cell / plan.width) * side + Math.floor(index / side)
    const i = row * plan.width * side + column
    const frame = evidence[sources[i]! - 1]
    const views = counts[i]!
    if (!frame) return { column, row, views, photo: null, rgb: null, state: 'missing' as const }
    used.add(frame)
    const position = positions[i]!
    const photo = { captureId: frame.captureId, x: position % frame.width, y: Math.floor(position / frame.width) }
    const rgb: [number, number, number] = [pixels[4 * i]!, pixels[4 * i + 1]!, pixels[4 * i + 2]!]
    const green = greenSample(...rgb, plan.excessGreenDn)
    const state = !pixels[4 * i + 3] ? 'repeated' : green < 0 ? 'clipped' : green ? 'green' : 'other'
    return { column, row, views, photo, rgb, state }
  })
  return { visitId, points, frames: [...used] }
}

type Inspection = { selection?: Selection, cell?: number, request?: { visitId: string, radiusMm: number } }
async function renderCampaign(routePath: string, campaignPath: string, mode: 'publish' | 'verify', mapRoot: string, pinnedWorksheet: unknown,
  { selection, cell, request }: Inspection = {}) {
  const routeText = await readMissionFile(routePath, { maxBytes: 32768, preserveBom: true })
  const plan = pestRoute(routeText), { width, height, pitch, world } = grid(plan)
  let winner: PixelSource | null = null
  let trace: { winner: PixelSource | null, png: Uint8Array, views: number, reused: boolean, unsupported: boolean } | undefined
  if (selection) {
    id(selection.visitId)
    int(selection.column, 0, width - 1)
    int(selection.row, 0, height - 1)
  }
  const raw = await readMissionFile(campaignPath, { maxBytes: 6 * MiB, preserveBom: true })
  if (mode === 'verify' && pestHash(raw) !== pinnedWorksheet) invalid()
  const parsed = parseJsonSafe(raw, invalid) as Record<string, any>
  const base = dirname(resolve(mapRoot))
  if (parsed?.profile === 'imx500-archive-log-v1' && mode === 'publish' && dirname(resolve(campaignPath)) !== base) invalid()
  const archive = parsed?.profile === 'imx500-archive-log-v1'
    ? await prepareArchivedRegistration(campaignPath, base, parsed, plan.routeSha256, plan.crs) : undefined
  const prepare = parsed?.profile === 'imx500-still-log-v1' ? prepareStillRegistration
    : parsed?.profile === 'imx500-registration-v1' || parsed?.profile === 'imx500-field-log-v1' ? prepareSeriesRegistration : null
  const series = mode === 'publish' && prepare ? await prepare(campaignPath, parsed, plan.routeSha256, plan.crs) : undefined
  const text = series?.text ?? raw
  const input = record(archive?.campaign ?? (series ? parseJsonSafe(text, invalid) : parsed), 'profile routeSha256 geometry independence calibrationId toleranceMm maxVisitSpanMs visits')
  const wide = input.profile === 'plane-registration-v2' || !!archive
  if (!wide && Buffer.byteLength(text) > 2 * MiB) invalid()
  if ((input.profile !== 'plane-registration-v1' && !wide) || input.routeSha256 !== plan.routeSha256 || input.geometry !== 'declared-flat-undistorted'
    || input.independence !== 'declared-held-out' || !Array.isArray(input.visits) || !input.visits.length || input.visits.length > 64
    || input.visits.length * width * height > 2500000 || input.visits.length * plan.width * plan.height > 65536) invalid()
  const calibrationId = id(input.calibrationId), toleranceMm = int(input.toleranceMm, 1, 1000000)
  if (toleranceMm * 4 >= plan.cellMm) invalid()
  const maxSpan = int(input.maxVisitSpanMs, 0, 86400000)
  if (cell !== undefined) {
    int(cell, 0, plan.width * plan.height - 1)
    if (input.visits.length < 2) invalid()
  }
  const inspections = []
  const seenVisits = new Set<string>(), frames = new Set<string>(), triggers = new Set<string>()
  // Hash every regenerated file in publication order. Verification needs
  // the bytes only for the requested trace, never a second full dataset.
  const files: { path: string, bytes: number, sha256: string }[] = []
  const entries: CompletedArtifactEntry[] = [], photos: ArchivePhoto[] = []
  function emit(...items: CompletedArtifactEntry[]) {
    for (const { path, contents } of items) {
      files.push({ path, bytes: typeof contents === 'string' ? Buffer.byteLength(contents) : contents.length, sha256: pestHash(contents) })
      if (mode === 'publish') entries.push({ path, contents })
    }
  }
  emit({ path: 'route.json', contents: routeText }, { path: 'images/campaign.json', contents: text })
  if (archive) emit(...archive.tables)
  const visits = [], results = []
  let joins: ReturnType<typeof reviewJoins> | undefined
  const earlierMarks: EarlierMarks = new Map()
  const checkpoints = campaignCheckpoints(toleranceMm)
  const readPhoto = archive?.readPhoto ?? campaignPhotos(campaignPath, toleranceMm, wide ? 'plane-registration-v2' : 'plane-registration-v1', series?.paths)
  let baseline: ReturnType<typeof colourSupport> | undefined
  const offsets = [-pitch / 4, pitch / 4]
  let previousTime = -1, previousSequence = -1, work = 0
  const detail = fineOffsets.map(fraction => fraction * pitch)
  const fine = new Int16Array(width * height)
  const shifted = new Int16Array(width * height)
  const phases = staggerOffsets(plan.samplesPerSide, pitch)
  // The working arrays are shared. Missing sources must not carry
  // earlier colour or position data into the next visit.
  const margin = new Float64Array(width * height)
  const quarters = new Int16Array(width * height)
  const interpolated = new Float64Array(width * height)
  const positions = new Uint32Array(width * height)
  let decodedBytes = 0
  // Decoded sensor frames are temporary. Collect at a photo boundary
  // after 16 MiB of rasters, before another decode or map encoding.
  function releasePhotos() {
    if (decodedBytes < 16 * MiB) return
    collectGarbageIfAvailable()
    decodedBytes = 0
  }
  for (const item of input.visits) {
    const v = record(item, 'sequence visitId triggers images')
    const visitId = id(v.visitId), sequence = int(v.sequence, 0, 1000000)
    const target = selection?.visitId === visitId ? selection.row * width + selection.column : -1
    if (seenVisits.has(visitId) || sequence <= previousSequence || (!seenVisits.size && sequence !== 0)
      || !Array.isArray(v.triggers) || !Array.isArray(v.images) || !v.images.length || v.images.length > (wide ? 640 : 64) || v.images.length !== v.triggers.length) invalid()
    seenVisits.add(visitId)
    previousSequence = sequence
    const log = new Map<string, { captureId: string, capturedAtMs: number, sha256: string, origin?: unknown }>()
    for (const event of v.triggers) {
      const linked = wide && event && Object.hasOwn(event, 'origin')
      const t = record(event, 'triggerId captureId capturedAtMs imageSha256' + (linked ? ' origin' : ''))
      if (linked) {
        const ids = event.origin?.profile === 'imx500-full-still-v1' ? stillIds(t.origin, t.imageSha256) : seriesIds(t.origin)
        if (ids.captureId !== t.captureId || ids.triggerId !== t.triggerId || ids.calibrationId !== calibrationId) invalid()
      }
      const triggerId = id(t.triggerId), captureId = id(t.captureId)
      const capturedAtMs = int(t.capturedAtMs, 0, maxSupportedUtcMs)
      if (triggers.has(triggerId) || frames.has(captureId) || capturedAtMs <= previousTime || typeof t.imageSha256 !== 'string') invalid()
      triggers.add(triggerId)
      frames.add(captureId)
      log.set(triggerId, { captureId, capturedAtMs, sha256: t.imageSha256, origin: t.origin })
    }
    const times = [...log.values()].map(t => t.capturedAtMs), capturedAtMs = Math.max(...times)
    if (capturedAtMs - Math.min(...times) > maxSpan || frames.size > (wide ? photoArchiveLimits.photos : 256)) invalid()
    previousTime = capturedAtMs
    const inspectVisit = cell !== undefined && (!results.length || results.length === input.visits.length - 1)
    const marks: ReturnType<typeof joinMarks>[] = []
    const evidence: FrameEvidence[] = []
    const pixels = Buffer.alloc(width * height * 4)
    const sources = wide ? new Uint16Array(width * height) : Buffer.alloc(width * height)
    const counts = wide ? new Uint16Array(width * height) : Buffer.alloc(width * height)
    margin.fill(-1)
    quarters.fill(0)
    fine.fill(missingColour)
    shifted.fill(missingColour)
    interpolated.fill(0)
    positions.fill(0)
    for (const item of v.images) {
      const image = record(item, 'captureId triggerId capturedAtMs registration')
      const captureId = id(image.captureId), triggerId = id(image.triggerId)
      const trigger = log.get(triggerId) ?? invalid()
      if (trigger.captureId !== captureId || trigger.capturedAtMs !== image.capturedAtMs) invalid()
      log.delete(triggerId)
      const filename = captureId + '.png'
      releasePhotos()
      const { bytes, source, size, plane, raster, channels } = await readPhoto(filename, trigger.sha256, image.registration)
      if (trigger.origin && Object.hasOwn(trigger.origin, 'profile')
        && (size.width !== fullStill.width || size.height !== fullStill.height || channels !== 4)) invalid()
      decodedBytes += raster.data.byteLength
      checkpoints.add(plane, results.length, evidence.length)
      if (request?.visitId === visitId) marks.push(joinMarks(plane))
      else if (request && !joins) addEarlierMarks(earlierMarks, visitId, plane)
      const { sample, residuals, maxControl } = plane
      const original = { path: 'images/' + filename, bytes: bytes.length, sha256: trigger.sha256 }
      if (!archive) files.push(original)
      if (!archive && mode === 'publish') {
        if (wide) photos.push({ ...original, source })
        else entries.push({ path: original.path, contents: bytes })
      }
      evidence.push({ captureId, triggerId, capturedAtMs: trigger.capturedAtMs, imageSha256: trigger.sha256, ...(trigger.origin ? { origin: trigger.origin } : {}), ...size, residuals, maxControl })
      // The inverse projection accepts only points inside the four controls.
      // Pad the enclosing box by one pixel for boundary roundoff. Keep v1's
      // original full-frame work accounting and winner order unchanged.
      const col = plane.control.map(p => (p.position[0] - plan.westMm) / pitch)
      const row = plane.control.map(p => (p.position[1] + plan.northMm) / pitch)
      const left = wide ? Math.max(0, Math.floor(Math.min(...col)) - 1) : 0
      const top = wide ? Math.max(0, Math.floor(Math.min(...row)) - 1) : 0
      const right = wide ? Math.min(width, Math.ceil(Math.max(...col)) + 1) : width
      const bottom = wide ? Math.min(height, Math.ceil(Math.max(...row)) + 1) : height
      work += Math.max(0, right - left) * Math.max(0, bottom - top)
      if (work > 32000000) invalid()
      const pt = { u: 0, v: 0, x: 0, y: 0, margin: 0 }
      const sub = { u: 0, v: 0, x: 0, y: 0, margin: 0 }
      const sampleInto = plane.sampleInto
      for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
        const i = y * width + x
        const east = plan.westMm + (x + 0.5) * pitch, north = plan.northMm - (y + 0.5) * pitch
        if (!sampleInto(east, north, pt)) continue
        const index = channels * (pt.y * size.width + pt.x)
        if (channels === 4 && raster.data[index + 3] !== 255) continue
        counts[i] = counts[i]! + 1
        // Prefer the most interior supported view. The declared image order breaks ties.
        // Linked full stills may share a projected edge. Suppress
        // sub-micropixel roundoff when comparing separately fitted planes.
        const tie = archive ? 1e-7 / fullStill.width : 0
        if (pt.margin <= margin[i]! + tie) continue
        margin[i] = pt.margin
        sources[i] = evidence.length
        positions[i] = pt.y * size.width + pt.x
        if (i === target) winner = { frame: evidence[evidence.length - 1]!, x: pt.x, y: pt.y, bytes }
        for (let k = 0; k < 3; k++) pixels[4 * i + k] = raster.data[index + k]!
        pixels[4 * i + 3] = 1
        // A replacement winner must replace all surrounding readings as well.
        let sum = 0, weightedSum = 0
        quadrant: for (const dx of offsets) for (const dy of offsets) {
          if (!sampleInto(east + dx, north + dy, sub)) { sum = missingColour; break quadrant }
          const j = channels * (sub.y * size.width + sub.x)
          const r = raster.data[j]!, g = raster.data[j + 1]!, b = raster.data[j + 2]!
          if ((channels === 4 && raster.data[j + 3] !== 255) || greenSample(r, g, b, plan.excessGreenDn) < 0) {
            sum = missingColour
            break quadrant
          }
          sum += 2 * g - r - b
          weightedSum += weightedGreen(raster.data, size.width, channels, sub.u, sub.v)
        }
        // Keep the winning camera for every reading. A missing subpixel
        // prevents a loss decision, even if an earlier winner was complete.
        for (let pass = 0; pass < 2; pass++) {
          const horizontal = pass ? phases[y % phases.length]! : detail
          const vertical = pass ? phases[x % phases.length]! : detail
          let total = 0
          dense: for (const dx of horizontal) for (const dy of vertical) {
            if (!sampleInto(east + dx, north + dy, sub)) { total = missingColour; break dense }
            const j = channels * (sub.y * size.width + sub.x)
            const r = raster.data[j]!, g = raster.data[j + 1]!, b = raster.data[j + 2]!
            if ((channels === 4 && raster.data[j + 3] !== 255) || greenSample(r, g, b, plan.excessGreenDn) < 0) {
              total = missingColour
              break dense
            }
            total += 2 * g - r - b
          }
          if (pass) shifted[i] = total
          else fine[i] = total
        }
        quarters[i] = sum
        interpolated[i] = sum === missingColour ? NaN : weightedSum
      }
    }
    releasePhotos()
    if (request?.visitId === visitId) joins = reviewJoins(plan, visitId, request.radiusMm, toleranceMm, sources, marks, earlierMarks)
    let unknown = 0, overlap = 0
    for (let i = 0; i < sources.length; i++) {
      if (!sources[i]) unknown++
      if (counts[i]! > 1) overlap++
    }
    if (unknown === sources.length || log.size) invalid()
    let preview: ReturnType<typeof createImageData> | undefined = createImageData(width, height, { hasAlpha: true, bitDepth: 8 })
    preview.data.set(pixels)
    for (let i = 0; i < sources.length; i++) preview.data[i * 4 + 3] = sources[i] ? 255 : 0
    emit({ path: visitId + '.tif', contents: registeredGeoTiff(plan, preview.data) })
    const png = await encode(preview, 'png')
    preview = undefined
    // Keep the observed map and original photo available for inspection.
    // The scouting history uses validity bits to withhold unsupported cells.
    const reusedCells = checkSampleSupport(plan, sources, positions, pixels)
    const inspect = inspectVisit
      ? cellSources(plan, cell, visitId, evidence, sources, positions, counts, pixels) : undefined
    const support = colourSupport(plan, pixels, quarters, interpolated, fine, shifted, baseline)
    if (inspect && cell !== undefined) {
      const withheld = support.withheld.includes(cell)
      const votes = support.cover[cell]!
      const sum = support.colour[cell]!
      const surroundingMeanDn = votes < 0 || !Number.isFinite(sum) ? null : sum / (4 * plan.samplesPerSide ** 2)
      const weighted = support.weighted[cell]!
      const weightedMeanDn = votes < 0 || !Number.isFinite(weighted) ? null : weighted / (4 * plan.samplesPerSide ** 2)
      const dense = support.dense[cell]!
      const fineMeanDn = votes < 0 || !Number.isFinite(dense) ? null : dense / (16 * plan.samplesPerSide ** 2)
      const staggered = support.staggered[cell]!
      const staggeredMeanDn = votes < 0 || !Number.isFinite(staggered) ? null : staggered / (4 * plan.samplesPerSide ** 2)
      const partialGain = support.partialGain.get(cell)
      inspections.push({ ...inspect, withheld, ...(partialGain && { partialGain }), ...(support.concealed.includes(cell) && { lossMayBeHidden: true as const }), commonGainPossible: support.gainAmbiguous.get(cell) === 'uniform',
        varyingGainOnly: support.gainAmbiguous.get(cell) === 'varying', surroundingMeanDn, weightedMeanDn, fineMeanDn, staggeredMeanDn, green: withheld || votes < 0 ? null : votes })
    }
    baseline ??= support
    const unsupportedCells = support.withheld
    if (target >= 0) {
      const n = plan.samplesPerSide
      const cell = Math.floor(target / (width * n)) * plan.width + Math.floor(target % width / n)
      trace = { winner, png, views: counts[target]!, reused: reusedCells.includes(cell), unsupported: unsupportedCells.includes(cell) }
    }
    const sourceBytes = Buffer.isBuffer(sources) ? sources : Buffer.alloc(sources.length * 2)
    if (wide) for (let i = 0; i < sources.length; i++) sourceBytes.writeUInt16LE(sources[i]!, i * 2)
    emit({ path: visitId + '.png', contents: png }, { path: visitId + '.pgw', contents: world }, { path: visitId + (wide ? '.sources16le' : '.sources'), contents: sourceBytes })
    const registrationId = 'r-' + pestHash(JSON.stringify([plan.routeSha256, calibrationId, toleranceMm, item, pestHash(sourceBytes)])).slice(0, 62)
    const captureId = 'map-' + visitId.slice(0, 48) + '-' + sequence
    const sha256 = pestHash(JSON.stringify([plan.routeSha256, sequence, visitId, captureId, capturedAtMs, calibrationId, registrationId, toleranceMm, pestHash(pixels)]))
    visits.push({ sequence, visitId, captureId, capturedAtMs, calibrationId, registrationId, errorMm: toleranceMm, sha256, data: pixels.toString('base64') })
    results.push({ visitId, registrationId, evidence, unknown, overlap, ...(unsupportedCells.length ? { unsupportedCells } : {}), ...(reusedCells.length ? { reusedCells } : {}) })
  }
  const history = JSON.stringify({ routeSha256: plan.routeSha256, visits }) + '\n'
  if (Buffer.byteLength(history) > pestLimit) invalid()
  emit({ path: 'history.json', contents: history })
  const reusedPixelCells = results.reduce((sum, r) => sum + (r.reusedCells?.length ?? 0), 0)
  const unsupportedLossCells = results.reduce((sum, r) => sum + (r.unsupportedCells?.length ?? 0), 0)
  const summary = {
    ...(archive ? { archives: archive.archives, linkedSourceBytes: archive.sourceBytes } : {}),
    ...(unsupportedLossCells ? { unsupportedLossCells } : {}),
    ...(reusedPixelCells ? { reusedPixelCells } : {}),
    profile: input.profile, source: plan.source, crs: plan.crs, width, height, pitchMm: pitch, images: frames.size, visits: results.length,
    unknownPixels: results.reduce((sum, r) => sum + r.unknown, 0), physicalAccuracyVerified: false, terrainReconstructed: false,
  }
  const manifest = JSON.stringify({ ...summary, results, files }) + '\n'
  if (selection && !trace) invalid()
  const radiusMm = plan.repeatChecks?.maxDistanceMm
  const coverage = radiusMm === undefined ? undefined : { ...plan, radiusMm }
  // A source already consumed can change during a long survey. Recheck
  // the complete pinned set before returning anything for publication.
  if (archive) await archive.recheck()
  return { linked: archive?.sources, joins, entries, photos, manifest, summary, results, routeText, history, files, trace, inspections, checkpoints: checkpoints.report(coverage) }
}

export async function registerRgbCampaign(routePath: string, campaignPath: string, destination: string) {
  const { entries, photos, manifest, summary, checkpoints } = await renderCampaign(routePath, campaignPath, 'publish', destination, undefined)
  if (summary.profile === 'plane-registration-v2') await writePhotoArchive(destination, entries, manifest, photos, { owned: true })
  else await writeCompletedArtifact(destination, entries, manifest, { owned: true })
  return { ...summary, manifestSha256: pestHash(manifest), checkpoints }
}

// Work on a private, stationary copy. Generate paths from the validated
// campaign, never from the supplied manifest. Reject extra GIS sidecars.
async function verifiedCampaign(directory: string, digest: string, inspection?: Inspection) {
  if (!directory || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) invalid()
  const root = resolve(directory), images = join(root, 'images')
  const rootBefore = await lstat(root)
  const imagesBefore = await lstat(images)
  if (rootBefore.isSymbolicLink() || !rootBefore.isDirectory() || imagesBefore.isSymbolicLink() || !imagesBefore.isDirectory()) invalid()
  const saved = await readBytes(join(root, 'manifest.json'), completedArtifactLimits.manifestBytes, 1)
  if (pestHash(saved) !== digest) invalid()
  const parsedManifest = parseJsonSafe(saved.toString('utf8'), invalid)
  if (!isPlainRecord(parsedManifest) || !Array.isArray(parsedManifest.files)) invalid()
  const worksheet = parsedManifest.files[1]
  if (!isPlainRecord(worksheet) || worksheet.path !== 'images/campaign.json' || typeof worksheet.sha256 !== 'string') invalid()
  const { linked, joins, manifest, files, summary, results, routeText, history, trace, checkpoints, inspections } = await renderCampaign(
    join(root, 'route.json'), join(images, 'campaign.json'), 'verify', root, worksheet.sha256, inspection)
  if (!saved.equals(Buffer.from(manifest))) invalid()
  const expected = new Set(['manifest.json', 'images', ...files.map(file => file.path)])
  for (const prefix of ['', 'images/']) {
    for await (const entry of await opendir(join(root, prefix))) {
      const path = prefix + entry.name
      if (entry.isSymbolicLink() || !expected.delete(path) || !(path === 'images' ? entry.isDirectory() : entry.isFile())) invalid()
    }
  }
  if (expected.size) invalid()
  // Recheck the saved files in bounded chunks and read one byte beyond each expected end.
  const scratch = Buffer.alloc(128 * 1024)
  for (const file of files) {
    const handle = await open(join(root, file.path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size !== file.bytes) invalid()
      const hash = createHash('sha256')
      let total = 0
      while (total <= file.bytes) {
        const limit = Math.min(scratch.length, file.bytes + 1 - total)
        const { bytesRead } = await handle.read(scratch, 0, limit, null)
        if (!bytesRead) break
        hash.update(scratch.subarray(0, bytesRead))
        total += bytesRead
      }
      if (total !== file.bytes || hash.digest('hex') !== file.sha256) invalid()
    }
    finally { await handle.close() }
  }
  const rootAfter = await lstat(root)
  const imagesAfter = await lstat(images)
  if (rootAfter.isSymbolicLink() || !rootAfter.isDirectory() || rootAfter.dev !== rootBefore.dev || rootAfter.ino !== rootBefore.ino
    || imagesAfter.isSymbolicLink() || !imagesAfter.isDirectory() || imagesAfter.dev !== imagesBefore.dev || imagesAfter.ino !== imagesBefore.ino) invalid()
  const support = summary.reusedPixelCells ? { reusedCellsByVisit: results.map(row => row.reusedCells ?? []) } : {}
  const losses = summary.unsupportedLossCells ? { unsupportedCellsByVisit: results.map(row => row.unsupportedCells ?? []) } : {}
  const receipt = { ...summary, ...support, ...losses, manifestSha256: digest, verifiedFiles: files.length, producerAuthenticated: false }
  return { linked, joins, receipt, routeText, history, trace, checkpoints, files, inspections }
}

export async function verifyRgbJoins(directory: string, digest: string, visitId: string, radiusMm: number) {
  const request = { visitId: id(visitId), radiusMm: int(radiusMm, 1, 500000) }
  const { receipt, joins } = await verifiedCampaign(directory, digest, { request })
  if (!joins) return invalid()
  return { receipt, joins }
}

export async function verifyRgbCampaign(directory: string, digest: string) {
  const { receipt, routeText, history, checkpoints } = await verifiedCampaign(directory, digest)
  return { receipt, routeText, history, checkpoints }
}

export async function traceRgbPixel(directory: string, digest: string, visitId: string, column: number, row: number) {
  const { receipt, routeText, trace } = await verifiedCampaign(directory, digest, { selection: { visitId, column, row } })
  if (!trace) invalid()
  const plan = pestRoute(routeText), n = plan.samplesPerSide
  const { winner, png, views } = trace
  const sample = 'cell-' + (Math.floor(row / n) * plan.width + Math.floor(column / n))
  const point = {
    ...(trace.unsupported ? { unsupportedLoss: true } : {}),
    ...(trace.reused ? { reusedSourcePixel: true } : {}),
    visitId, column, row, sample, views,
    eastM: (plan.westMm + (column + 0.5) * receipt.pitchMm) / 1000,
    northM: (plan.northMm - (row + 0.5) * receipt.pitchMm) / 1000,
    photo: winner ? { ...winner.frame, column: winner.x, row: winner.y } : null,
  }
  return { receipt, point, png, original: winner?.bytes }
}

export async function traceRgbCell(directory: string, digest: string, sample: string) {
  if (typeof sample !== 'string' || !/^cell-(0|[1-9][0-9]{0,3})$/.test(sample)) invalid()
  const cell = Number(sample.slice(5))
  const { linked, receipt, routeText, files, inspections } = await verifiedCampaign(directory, digest, { cell })
  const plan = pestRoute(routeText)
  const paths = new Set(inspections.flatMap(v => v.frames.map(f => 'images/' + f.captureId + '.png')))
  // A cell can have many candidates. Load only the winning originals,
  // in campaign order, after verifying the whole archive.
  const images = []
  let remaining = 64 * MiB
  const candidates = linked
    ? Array.from(linked, ([name, file]) => ({ ...file, path: 'images/' + name }))
    : files.map(file => ({ ...file, source: join(directory, file.path) }))
  for (const file of candidates) {
    if (!paths.has(file.path)) continue
    if (file.bytes > remaining) throw new RangeError('Cell review photo byte limit')
    const contents = await readBytes(file.source, file.bytes, file.bytes)
    if (pestHash(contents) !== file.sha256) invalid()
    images.push({ path: file.path, contents })
    remaining -= contents.length
  }
  if (images.length !== paths.size || inspections.length !== 2) invalid()
  const eastM = (plan.westMm + (cell % plan.width + .5) * plan.cellMm) / 1000
  const northM = (plan.northMm - (Math.floor(cell / plan.width) + .5) * plan.cellMm) / 1000
  return { receipt, sample, eastM, northM, side: plan.samplesPerSide, threshold: plan.excessGreenDn, inspections, images }
}
