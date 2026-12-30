import { int } from './patrol-input'

const side = 640
const pixels = side * side
const threshold = 100000
type Candidate = { tile: number, score: number, box: [number, number, number, number] }

function starts(length: number) {
  const intervals = Math.ceil((length - side) / 512)
  return Array.from({ length: intervals + 1 }, (_, i) => Math.round((length - side) * i / Math.max(1, intervals)))
}

// Ownership partitions the overlap. A completed tile adds only pixels
// outside the earlier full rows and earlier tiles in the current row.
export function herdTiles(width: number, height: number) {
  int(width, side, 16384)
  int(height, side, 16384)
  if (width * height > 32000000) throw new RangeError('Photo too large')
  const xs = starts(width), ys = starts(height)
  return ys.flatMap((y, row) => xs.map((x, column) => ({
    x, y, newPixels: (column ? x - xs[column - 1]! : side) * (row ? y - ys[row - 1]! : side),
  })))
}

function duplicate(a: Candidate, b: Candidate) {
  const [l, t, r, d] = a.box, [x, y, u, v] = b.box
  const intersection = Math.max(0, Math.min(r, u) - Math.max(l, x)) * Math.max(0, Math.min(d, v) - Math.max(t, y))
  return 20 * intersection > 9 * ((r - l) * (d - t) + (u - x) * (v - y) - intersection)
}

// YOLOX-S COCO, raw output in stride order. Keep the top class only.
// Box coordinates use thousandths of an original image pixel.
function decode(data: Float32Array, x: number, y: number, tile: number, width: number, height: number) {
  if (!(data instanceof Float32Array) || data.length !== 8400 * 85) throw new Error('Invalid detector output')
  const candidates: Candidate[] = []
  let offset = 0
  for (const stride of [8, 16, 32]) {
    for (let row = 0; row < side / stride; row++) {
      for (let col = 0; col < side / stride; col++, offset += 85) {
        let best = 5
        for (let i = 0; i < 85; i++) {
          const value = data[offset + i]!
          if (!Number.isFinite(value) || (i >= 4 && (value < 0 || value > 1))) throw new Error('Invalid detector score')
          if (i > 5 && value > data[offset + best]!) best = i
        }
        const score = data[offset + 4]! * data[offset + best]!
        if (best !== 5 + 19 || score * 1000000 < threshold) continue
        const cx = (data[offset]! + col) * stride, cy = (data[offset + 1]! + row) * stride
        const w = Math.exp(data[offset + 2]!) * stride / 2, h = Math.exp(data[offset + 3]!) * stride / 2
        if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(w) || !Number.isFinite(h)
          || !(w > 0) || !(h > 0) || w > side * 2 || h > side * 2 || cx < -stride || cy < -stride || cx > side + stride || cy > side + stride) {
          throw new Error('Invalid detector box')
        }
        const rawX1 = (x + cx - w) * 1000, rawY1 = (y + cy - h) * 1000
        const rawX2 = (x + cx + w) * 1000, rawY2 = (y + cy + h) * 1000
        if (![rawX1, rawY1, rawX2, rawY2].every(Number.isFinite)) throw new Error('Invalid detector box')
        const x1 = Math.max(0, Math.round(rawX1))
        const y1 = Math.max(0, Math.round(rawY1))
        const x2 = Math.min(width * 1000, Math.round(rawX2))
        const y2 = Math.min(height * 1000, Math.round(rawY2))
        if (x1 >= x2 || y1 >= y2) continue
        candidates.push({ tile, score, box: [x1, y1, x2, y2] })
      }
    }
  }
  return candidates
}

export async function scanHerdPixels(width: number, height: number, rgba: Uint8ClampedArray,
  infer: (bgr: Float32Array) => Promise<Float32Array>, signal?: AbortSignal) {
  const tiles = herdTiles(width, height)
  if (!(rgba instanceof Uint8ClampedArray) || (typeof SharedArrayBuffer !== 'undefined' && rgba.buffer instanceof SharedArrayBuffer) || rgba.length !== width * height * 4) throw new Error('Incomplete photo')
  const raw: Candidate[] = []
  let unknownPixels = width * height
  let stoppedReason: 'aborted' | 'inference-error' | null = null
  let inferenceError: string | null = null
  const completed = []
  const input = new Float32Array(3 * pixels)
  for (const [index, tile] of tiles.entries()) {
    if (signal?.aborted) { stoppedReason = 'aborted'; break }
    for (let dy = 0, dst = 0; dy < side; dy++) {
      let src = ((tile.y + dy) * width + tile.x) * 4
      for (let dx = 0; dx < side; dx++, dst++, src += 4) {
        input[dst] = rgba[src + 2]!
        input[dst + pixels] = rgba[src + 1]!
        input[dst + 2 * pixels] = rgba[src]!
      }
    }
    let output: Float32Array
    try { output = await infer(input) }
    catch (error) {
      stoppedReason = signal?.aborted ? 'aborted' : 'inference-error'
      inferenceError = error instanceof Error ? error.message.slice(0, 200) : 'Inference failed'
      break
    }
    if (signal?.aborted) { stoppedReason = 'aborted'; break }
    const found = decode(output, tile.x, tile.y, index, width, height)
    if (raw.length + found.length > 8192) throw new RangeError('Proposal budget exceeded')
    raw.push(...found)
    completed.push({ ...tile, proposals: found.length })
    unknownPixels -= tile.newPixels
  }
  const kept: Candidate[] = []
  if (!unknownPixels) {
    for (const next of raw.sort((a, b) => b.score - a.score)) {
      if (kept.some(prior => duplicate(next, prior))) continue
      if (kept.length >= 128) throw new RangeError('Too many cattle proposals')
      kept.push(next)
    }
  }
  return {
    width, height, side, thresholdMillionths: threshold, expectedTiles: tiles.length, completed,
    unknownPixels, remaining: tiles.slice(completed.length), proposals: unknownPixels ? null : kept,
    stoppedReason, inferenceError,
    absenceVerified: false, individualCountVerified: false,
  }
}
