import { rotatedGrid } from './rotated-grid'
import type { VolumeXY } from '../volumes/types'
import { fieldMarkerWords, rotateFieldWord } from './field-markers'
import { fitQuadrilateral } from './registration'
import type { CheckerImage } from './checker-centres'

// OpenCV 4.10 extendDictionary(32, 3), seed 0. Read the interior of
// generateImageMarker at 5 px wide, row major, white = 1, MSB first.
const words = [242, 279, 421, 269, 202, 53, 251, 207, 418, 65, 126, 370, 26, 300, 72, 496,
  478, 120, 393, 362, 80, 212, 12, 6, 501, 132, 464, 21, 290, 94, 131, 369]

function rotations() {
  const codes = new Map<number, number>()
  for (const [id, word] of words.entries()) {
    let bits = word
    for (let i = 0; i < 4; i++) {
      if (codes.has(bits)) throw new Error('Ambiguous marker rotation')
      codes.set(bits, id)
      let next = 0
      for (const index of [6, 3, 0, 7, 4, 1, 8, 5, 2]) next = next * 2 + ((bits >> (8 - index)) & 1)
      bits = next
    }
  }
  return codes
}
const dictionary = rotations()
type Reading = { code: number, x: number, y: number, oneCellAlternatives: number[] }

function alternatives(word: number, code: number) {
  const ids = new Set<number>()
  for (let i = 0; i < 9; i++) {
    const other = dictionary.get(word ^ (1 << i))
    if (other !== undefined && other !== code) ids.add(other)
  }
  return [...ids].sort((a, b) => a - b)
}

type Family = 'opencv-3' | 'field-6-v1'
let fieldCodes: Map<number, number> | undefined
function codesFor(family: Family) {
  if (family === 'opencv-3') return dictionary
  if (family !== 'field-6-v1') throw new RangeError('Unknown marker family')
  if (fieldCodes) return fieldCodes
  const codes = new Map<number, number>()
  for (const [id, word] of fieldMarkerWords().entries()) {
    let turn = word
    for (let i = 0; i < 4; i++) {
      const bits = Number.parseInt(turn, 2)
      if (codes.has(bits)) throw new Error('Ambiguous field marker rotation')
      codes.set(bits, id)
      turn = rotateFieldWord(turn)
    }
  }
  fieldCodes = codes
  return codes
}

// Estimate the two diagonal extremes then find the furthest pixels
// on opposite sides of that diagonal in the same dark component.
function corners(queue: Int32Array, count: number, width: number): VolumeXY[] {
  function extreme(a: VolumeXY, opposite?: VolumeXY, sign = 1): VolumeXY {
    let maximum = -Infinity, winner = 0
    for (let i = 0; i < count; i++) {
      const p = queue[i]!, dx = p % width + .5 - a[0], dy = Math.floor(p / width) + .5 - a[1]
      const value = opposite ? sign * (dx * (opposite[1] - a[1]) - dy * (opposite[0] - a[0])) : dx * dx + dy * dy
      if (value > maximum) {
        maximum = value
        winner = p
      }
    }
    return [winner % width + .5, Math.floor(winner / width) + .5]
  }
  const a = extreme([queue[0]! % width + .5, Math.floor(queue[0]! / width) + .5]), c = extreme(a)
  return [a, extreme(a, c), c, extreme(a, c, -1)]
}

function luminance(data: CheckerImage['data'], pixel: number) {
  const i = pixel * 4
  return (data[i]! + 2 * data[i + 1]! + data[i + 2]!) >> 2
}

// For an axis-aligned 8-cell face each colour transition brackets a
// grid line within half a pixel. Infer both pitch and centre from the
// raster alone. Reject this model if rows disagree or no pitch fits.
function gridCentre(data: CheckerImage['data'], start: number, stride: number, across: number, length: number, lines: number) {
  const edges = new Map<number, number>([[0, 0], [8, length]])
  for (let line = 0; line < lines; line++) {
    const origin = start + line * across
    let dark = true
    for (let i = 0; i < length; i++) {
      const current = luminance(data, origin + i * stride) < 128
      if (dark === current) continue
      const edge = Math.round(i * 8 / length)
      if (edges.has(edge) && edges.get(edge) !== i) return
      edges.set(edge, i)
      dark = current
    }
    if (!dark) return
  }
  let minPitch = 0, maxPitch = Infinity
  let low = -Infinity, high = Infinity
  for (const [a, u] of edges) for (const [b, v] of edges) {
    if (b <= a) continue
    minPitch = Math.max(minPitch, (v - u - 1) / (b - a))
    maxPitch = Math.min(maxPitch, (v - u + 1) / (b - a))
    if (a > 4 || b < 4) continue
    // Interpolate every pair spanning the centre. Each pair gives a
    // half-pixel interval even when the two edge errors are correlated.
    const middle = u + (4 - a) * (v - u) / (b - a)
    low = Math.max(low, middle - .5)
    high = Math.min(high, middle + .5)
  }
  if (minPitch < maxPitch && low < high) return (low + high) / 2
}

function readMarker(points: VolumeXY[], data: CheckerImage['data'], width: number, height: number, cells: number, codes: Map<number, number>): Reading | undefined {
  const sides = points.map(([x, y], i) => Math.hypot(x - points[(i + 1) % 4]![0], y - points[(i + 1) % 4]![1]))
  const side = Math.min(...sides)
  if (side < 4 * cells - 1 || Math.max(...sides) > Math.min(80, side * 1.3)) return
  for (const [i, [x, y]] of points.entries()) {
    const [u, v] = points[(i + 1) % 4]!, [s, t] = points[(i + 3) % 4]!
    if ((u - x) * (t - y) - (v - y) * (s - x) < .9 * sides[i]! * sides[(i + 3) % 4]!) return
  }
  let project: (point: VolumeXY) => VolumeXY
  try {
    project = fitQuadrilateral([[0, 0], [cells, 0], [cells, cells], [0, cells]], points)
  }
  catch {
    return
  }
  let word = 0, black = 0, white = 255
  for (let y = 0; y < cells; y++) for (let x = 0; x < cells; x++) {
    let low = 255, high = 0
    for (const a of [.4, .5, .6]) for (const b of [.4, .5, .6]) {
      let projected: VolumeXY
      try { projected = project([x + a, y + b]) }
      catch { return }
      const [u, v] = projected
      const px = Math.floor(u), py = Math.floor(v)
      if (!Number.isFinite(u) || !Number.isFinite(v) || px < 0 || py < 0 || px >= width || py >= height) return
      const value = luminance(data, py * width + px)
      low = Math.min(low, value)
      high = Math.max(high, value)
    }
    if (low < 128 && high >= 128) return
    const bit = low >= 128 ? 1 : 0
    if (bit) white = Math.min(white, low)
    else black = Math.max(black, high)
    if (x === 0 || y === 0 || x === cells - 1 || y === cells - 1) {
      if (bit) return
    }
    else word = word * 2 + bit
  }
  const code = codes.get(word)
  if (code === undefined || white - black < 50) return
  let center: VolumeXY
  try { center = project([cells / 2, cells / 2]) }
  catch { return }
  const [x, y] = center
  if (!Number.isFinite(x) || !Number.isFinite(y)) return
  return { code, x, y, oneCellAlternatives: codes === dictionary ? alternatives(word, code) : [] }
}

// No valid component contains more than 7,000 pixels. Finish a rejected
// component in place, storing the direction back to the parent in each
// visited byte. Zero is a queue root or an already processed pixel.
const maxComponent = 7000
function drain(dark: Uint8Array, width: number, root: number) {
  let p = root
  for (;;) {
    const x = p % width
    if (x && dark[p - 1] === 1) dark[--p] = 2
    else if (x + 1 < width && dark[p + 1] === 1) dark[++p] = 3
    else if (p >= width && dark[p - width] === 1) dark[p -= width] = 4
    else if (p + width < dark.length && dark[p + width] === 1) dark[p += width] = 5
    else {
      const parent = dark[p]
      if (!parent) return
      dark[p] = 0
      p += parent === 2 ? 1 : parent === 3 ? -1 : parent === 4 ? width : -width
    }
  }
}

function pixelCount(width: number, height: number) {
  const size = width * height
  if (![width, height].every(n => Number.isSafeInteger(n) && n >= 32 && n <= 8192) || size > 24000000)
    throw new RangeError('Expected bounded RGBA image')
  return size
}

// Review only. Even an exact match can be the wrong physical marker.
export function codedSurvey(image: CheckerImage, family: Family = 'opencv-3') {
  return createMarkerScanner(image.width, image.height, family).scan(image)
}

// A visit owns one fixed workspace. No image data or results are retained.
export function createMarkerScanner(width: number, height: number, family: Family) {
  const size = pixelCount(width, height)
  const codes = codesFor(family), cells = family === 'opencv-3' ? 5 : 8
  // Allow all four neighbours of the final candidate pixel before draining.
  const dark = new Uint8Array(size), queue = new Int32Array(maxComponent + 4)
  return {
    scratchBytes: dark.byteLength + queue.byteLength,
    scan(image: CheckerImage) {
      const { data } = image
      if (image.width !== width || image.height !== height || data.length !== 4 * size
        || (!(data instanceof Uint8Array) && !(data instanceof Uint8ClampedArray)))
        throw new RangeError('Expected bounded RGBA image')
      for (let i = 0; i < size; i++) dark[i] = luminance(data, i) < 128 ? 1 : 0
      return scanComponents(data, width, height, dark, queue, cells, codes, family)
    },
  }
}

function scanComponents(data: CheckerImage['data'], width: number, height: number, dark: Uint8Array, queue: Int32Array,
  cells: number, codes: Map<number, number>, family: Family) {
  const size = dark.length
  const readings: Reading[] = []
  let inspected = 0
  for (let start = 0; start < size; start++) {
    if (!dark[start]) continue
    let left = width, right = 0, top = height, bottom = 0, count = 1
    queue[0] = start
    dark[start] = 0
    for (let i = 0; i < count; i++) {
      const p = queue[i]!, x = p % width, y = Math.floor(p / width)
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
      if (x && dark[p - 1]) {
        dark[p - 1] = 0
        queue[count++] = p - 1
      }
      if (x + 1 < width && dark[p + 1]) {
        dark[p + 1] = 0
        queue[count++] = p + 1
      }
      if (p >= width && dark[p - width]) {
        dark[p - width] = 0
        queue[count++] = p - width
      }
      if (p + width < size && dark[p + width]) {
        dark[p + width] = 0
        queue[count++] = p + width
      }
      if (count > maxComponent) {
        for (let j = i + 1; j < count; j++) drain(dark, width, queue[j]!)
        break
      }
    }
    const w = right - left + 1, h = bottom - top + 1
    if (count < 220 || count > maxComponent || Math.min(w, h) < 20 || Math.max(w, h) > 115
      || count < .29 * w * h || left < 2 || top < 2 || right >= width - 2 || bottom >= height - 2) continue
    if (++inspected > 4096 || readings.length >= 512)
      return { family, status: 'overloaded' as const, readings: [], duplicates: [], registrationAllowed: false as const }
    let valid = true
    for (let y = top; valid && y <= bottom; y++) for (let x = left; x <= right; x++) {
      if (data[(y * width + x) * 4 + 3] !== 255) {
        valid = false
        break
      }
    }
    if (!valid) continue
    const points = corners(queue, count, width)
    const reading = readMarker(points, data, width, height, cells, codes)
    if (!reading) continue
    if (cells === 8) {
      const origin = top * width + left
      const x = gridCentre(data, origin, 1, width, w, h)
      const y = gridCentre(data, origin, width, 1, h, w)
      if (x !== undefined && y !== undefined) {
        reading.x = left + x
        reading.y = top + y
      }
      else {
        const refined = rotatedGrid({ data, width, height }, points, left, top, right, bottom)
        if (refined) Object.assign(reading, refined)
      }
    }
    readings.push(reading)
  }
  const seenCodes = new Set<number>(), duplicateCodes = new Set<number>()
  for (const reading of readings) {
    if (seenCodes.has(reading.code)) duplicateCodes.add(reading.code)
    else seenCodes.add(reading.code)
  }
  return { family, status: 'review' as const, readings, duplicates: [...duplicateCodes], registrationAllowed: false as const }
}
