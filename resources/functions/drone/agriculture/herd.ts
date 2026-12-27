import { isWgs84UtmCrs } from '../mapping/utm'
import { maxSupportedUtcMs, parseJsonSafe } from '../shared/browser-files'
import { sha256Hex } from '../shared/digest'
import { id, int, isCanonicalBase64, record } from './patrol-input'

export const herdByteLimit = 8 * 1024 * 1024
export const herdDigest = sha256Hex
function invalid(): never { throw new TypeError('Invalid herd patrol') }
function parse(text: string) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > herdByteLimit) invalid()
  return parseJsonSafe(text, invalid)
}
function time(value: unknown) { return int(value, 0, maxSupportedUtcMs) }

function block(text: string) {
  const b = record(parse(text), 'profile source blockId revision herdId herdRevision expectedHead validFromMs validUntilMs crs westMm northMm cellMm width height thresholdCk minCells maxCells maxAgeMs maxSkewMs maxSpeedMmPerS isolationCells tiles')
  if (b.profile !== 'herd-thermal-v1' || (b.source !== 'field' && b.source !== 'synthetic' && b.source !== 'benchmark')
    || !isWgs84UtmCrs(b.crs)
    || !Array.isArray(b.tiles) || !b.tiles.length || b.tiles.length > 64) invalid()
  const width = int(b.width, 1, 2048), height = int(b.height, 1, 2048), cellMm = int(b.cellMm, 1, 10000)
  const westMm = int(b.westMm, 100000000, 900000000), northMm = int(b.northMm, 0, 1e10)
  const validFromMs = time(b.validFromMs), validUntilMs = time(b.validUntilMs)
  if (width * height > 262144 || westMm + width * cellMm > 900000000 || northMm < height * cellMm || validFromMs >= validUntilMs) invalid()
  const tiles = new Map<string, { x: number, y: number, width: number, height: number }>()
  let pixels = 0
  for (const item of b.tiles) {
    const t = record(item, 'tileId x y width height'), tileId = id(t.tileId)
    const x = int(t.x, 0, width - 1), y = int(t.y, 0, height - 1)
    const w = int(t.width, 1, width - x), h = int(t.height, 1, height - y)
    pixels += w * h
    if (pixels > 1048576 || tiles.has(tileId)) invalid()
    tiles.set(tileId, { x, y, width: w, height: h })
  }
  const minCells = int(b.minCells, 1, width * height)
  return {
    profile: b.profile, source: b.source, blockId: id(b.blockId), revision: id(b.revision), herdId: id(b.herdId), herdRevision: id(b.herdRevision),
    expectedHead: int(b.expectedHead, 0, 100000), validFromMs, validUntilMs, crs: b.crs, westMm, northMm, cellMm, width, height,
    thresholdCk: int(b.thresholdCk, 15000, 50000), minCells, maxCells: int(b.maxCells, minCells, width * height),
    maxAgeMs: int(b.maxAgeMs, 1, 86400000), maxSkewMs: int(b.maxSkewMs, 0, 60000), maxSpeedMmPerS: int(b.maxSpeedMmPerS, 0, 100000),
    isolationCells: int(b.isolationCells, 1, 2048), tiles, blockSha256: herdDigest(text),
  }
}
type Block = ReturnType<typeof block>

export function parseHerdBlock(text: string) {
  return block(text)
}
export type HerdBlock = Block

function framesFromValue(raw: unknown, visitSha256: string, plan: Block, asOfMs: number) {
  const v = record(raw, 'visitId blockSha256 captures')
  if (v.blockSha256 !== plan.blockSha256 || !Array.isArray(v.captures) || v.captures.length > plan.tiles.size) invalid()
  const visitId = id(v.visitId), taken = new Set<string>(), used = new Set<string>()
  const captures = v.captures.map(item => {
    const c = record(item, 'tileId captureId calibrationId alignmentId capturedAtMs clockBoundMs errorCk positionBoundMm sha256 data')
    const tileId = id(c.tileId), captureId = id(c.captureId), tile = plan.tiles.get(tileId) ?? invalid()
    if (taken.has(tileId) || used.has(captureId) || typeof c.data !== 'string') invalid()
    taken.add(tileId)
    used.add(captureId)
    const pixels = tile.width * tile.height
    if (!isCanonicalBase64(c.data, pixels * 3)) invalid()
    const bytes = Buffer.from(c.data, 'base64'), pixelSha256 = herdDigest(bytes)
    if (bytes.length !== pixels * 3) invalid()
    let min = Infinity, max = -Infinity
    for (let i = 0; i < pixels; i++) {
      const ck = bytes.readUInt16LE(2 * i), mask = bytes[2 * pixels + i]!
      if (mask > 1 || (mask && (ck < 15000 || ck > 50000))) invalid()
      if (mask) { min = Math.min(min, ck); max = Math.max(max, ck) }
    }
    const capturedAtMs = time(c.capturedAtMs), clockBoundMs = int(c.clockBoundMs, 0, 60000)
    const earliest = capturedAtMs - clockBoundMs, latest = capturedAtMs + clockBoundMs
    const positionBoundMm = int(c.positionBoundMm, 0, 1000000)
    const errorCk = int(c.errorCk, 0, 10000), calibrationId = id(c.calibrationId), alignmentId = id(c.alignmentId)
    const sha256 = herdDigest(JSON.stringify([plan.blockSha256, visitId, tileId, captureId, calibrationId, alignmentId,
      capturedAtMs, clockBoundMs, errorCk, positionBoundMm, pixelSha256]))
    if (sha256 !== c.sha256) invalid()
    const reason = latest > asOfMs ? 'future' : asOfMs - earliest > plan.maxAgeMs ? 'stale'
      : 2 * positionBoundMm >= plan.cellMm ? 'registration' : min > max ? 'masked' : min === max ? 'flat' : null
    return {
      tileId, captureId, calibrationId, alignmentId, capturedAtMs, clockBoundMs,
      earliest, latest, errorCk, positionBoundMm, pixelSha256, sha256, bytes, tile, reason,
    }
  })
  const usable = captures.filter(c => !c.reason)
  const earliest = Math.min(...usable.map(c => c.earliest)), latest = Math.max(...usable.map(c => c.latest))
  const skewMs = usable.length ? latest - earliest : 0
  // Keep the entire time envelope and registration budget below half a cell.
  const motion = skewMs * plan.maxSpeedMmPerS + 1000 * Math.max(0, ...usable.map(c => c.positionBoundMm))
  const rejection = skewMs > plan.maxSkewMs ? 'skew' : 2 * motion >= plan.cellMm * 1000 ? 'motion' : null
  const missing = [...plan.tiles.keys()].filter(key => !taken.has(key))
  return { captures, visitId, visitSha256, skewMs, rejection, missing }
}

function frames(text: string, plan: Block, asOfMs: number) {
  return framesFromValue(parse(text), herdDigest(text), plan, asOfMs)
}

const absent = 0, cool = 1, warm = 2, uncertain = 4
function fuse(plan: Block, visit: ReturnType<typeof frames>) {
  const grid = new Uint8Array(plan.width * plan.height), support = new Uint8Array(grid.length)
  for (const c of visit.captures) {
    if (visit.rejection || c.reason) continue
    const { x, y, width, height } = c.tile
    for (let i = 0; i < width * height; i++) {
      if (!c.bytes[2 * width * height + i]) continue
      const index = (y + Math.floor(i / width)) * plan.width + x + i % width
      const ck = c.bytes.readUInt16LE(2 * i)
      const signal = ck - c.errorCk >= plan.thresholdCk ? warm : ck + c.errorCk < plan.thresholdCk ? cool : uncertain
      grid[index] = grid[index]! | signal
      support[index] = support[index]! + 1
    }
  }
  return { grid, overlapCells: support.reduce((n, count) => n + Number(count > 1), 0) }
}

function regions(plan: Block, grid: Uint8Array, visit: ReturnType<typeof frames>) {
  const { width, height, cellMm } = plan
  const labels = new Uint16Array(grid.length)
  const groups = []
  for (let seed = 0; seed < grid.length; seed++) {
    if (grid[seed] !== warm || labels[seed]) continue
    if (groups.length >= 4096) invalid()
    const label: number = groups.length + 1, cells = [seed]
    labels[seed] = label
    let partial = false, sumX = 0, sumY = 0
    let left = width, right = 0, top = height, bottom = 0
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i]!, x = cell % width, y = Math.floor(cell / width)
      sumX += x
      sumY += y
      if (x < left) left = x
      if (x + 1 > right) right = x + 1
      if (y < top) top = y
      if (y + 1 > bottom) bottom = y + 1
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) { partial = true; continue }
          const n = cell + dy * width + dx
          if (grid[n] === warm) {
            if (!labels[n]) { labels[n] = label; cells.push(n) }
          }
          else if (grid[n] !== cool) partial = true
        }
      }
    }
    const reason = partial ? 'edge-or-occlusion' : cells.length < plan.minCells ? 'small' : cells.length > plan.maxCells ? 'cluster' : null
    const captureIds = visit.captures.filter(c => {
      if (c.reason) return false
      if (right <= c.tile.x || left >= c.tile.x + c.tile.width || bottom <= c.tile.y || top >= c.tile.y + c.tile.height) return false
      return cells.some(cell => {
        const x = cell % width - c.tile.x, y = Math.floor(cell / width) - c.tile.y
        return x >= 0 && x < c.tile.width && y >= 0 && y < c.tile.height && !!c.bytes[2 * c.tile.width * c.tile.height + y * c.tile.width + x]
      })
    }).map(c => c.captureId).sort()
    const eastMm = plan.westMm + (sumX / cells.length + 0.5) * cellMm
    const northMm = plan.northMm - (sumY / cells.length + 0.5) * cellMm
    // A centroid can lie in a hole or between cells. Pick an actual warm cell
    // for inspection, breaking ties by row-major index.
    let inspectionCell = seed, nearest = Infinity
    for (const cell of cells) {
      const distance = Math.hypot((cell % width) * cells.length - sumX, Math.floor(cell / width) * cells.length - sumY)
      if (distance < nearest || (distance === nearest && cell < inspectionCell)) {
        nearest = distance
        inspectionCell = cell
      }
    }
    groups.push({ label, pixels: cells.length, bounds: { left, top, right, bottom }, reason, captureIds, eastMm, northMm, inspectionCell })
  }
  // A candidate is isolated only when its whole square neighbourhood is observed
  // and contains no other warm region. A summed-area table bounds the work.
  const stride = width + 1, prefix = new Uint32Array(stride * (height + 1))
  for (let y = 0; y < height; y++) {
    let row = 0
    for (let x = 0; x < width; x++) {
      if (grid[y * width + x] !== cool) row++
      prefix[(y + 1) * stride + x + 1] = prefix[y * stride + x + 1]! + row
    }
  }
  return groups.map(group => {
    const { left, top, right, bottom } = group.bounds
    const r = plan.isolationCells, x1 = left - r, x2 = right + r, y1 = top - r, y2 = bottom + r
    const isolationReview = !group.reason && x1 >= 0 && y1 >= 0 && x2 <= width && y2 <= height
      && prefix[y2 * stride + x2]! - prefix[y1 * stride + x2]! - prefix[y2 * stride + x1]! + prefix[y1 * stride + x1]! === group.pixels
    return { ...group, isolationReview }
  })
}

export function analyzeHerdPatrol(plan: HerdBlock, patrol: unknown, asOfMs: number, options: { includeGrid?: boolean, visitSha256?: string } = {}) {
  // Validate the structured patrol before computing a digest so untrusted objects
  // are never re-serialized with multi-MB base64 payloads or getter side effects.
  const visit = framesFromValue(patrol, options.visitSha256 ?? '', plan, time(asOfMs))
  const visitSha256 = options.visitSha256 ?? herdDigest(JSON.stringify([plan.blockSha256, visit.visitId, visit.captures.map(c => c.sha256)]))
  return summarizeHerdVisit(plan, { ...visit, visitSha256 }, asOfMs, options.includeGrid !== false)
}

function summarizeHerdVisit(plan: Block, visit: ReturnType<typeof frames>, asOfMs: number, includeGrid: boolean) {
  const { grid, overlapCells } = fuse(plan, visit)
  const groups = regions(plan, grid, visit)
  const candidateCount = groups.filter(g => !g.reason).length
  const unseenCells = grid.reduce((n, v) => n + Number(v === absent), 0)
  const uncertainCells = grid.reduce((n, v) => n + Number(v > warm), 0)
  const { captures, ...patrol } = visit
  const { tiles, ...settings } = plan
  const currentHerd = asOfMs >= plan.validFromMs && asOfMs <= plan.validUntilMs
    && captures.every(c => c.reason || (c.earliest >= plan.validFromMs && c.latest <= plan.validUntilMs))
  const complete = currentHerd && !unseenCells && !uncertainCells && candidateCount === groups.length
    && !visit.missing.length && !captures.some(c => c.reason)
  const summary = {
    status: complete ? 'screened' : 'partial', candidateCount, unresolvedGroups: groups.length - candidateCount,
    isolationReviews: groups.filter(g => g.isolationReview).length, unseenCells, uncertainCells, overlapCells,
    differenceFromExpected: complete ? candidateCount - plan.expectedHead : null,
    physicalAnimalVerified: false, identityAuthenticated: false,
  }
  const report = {
    ...settings, ...patrol, ...summary, currentHerd, asOfMs, groups,
    captures: captures.map(({ bytes: _, ...frame }) => frame), grid: includeGrid ? Array.from(grid) : [],
  }
  return { report, summary }
}

export function analyzeHerd(blockText: string, patrolText: string, asOfMs: number) {
  const plan = block(blockText), visit = frames(patrolText, plan, time(asOfMs))
  return summarizeHerdVisit(plan, visit, asOfMs, true)
}
