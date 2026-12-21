import { herdByteLimit, herdDigest } from './herd'
import { id, int } from './patrol-input'

type Box = [number, number, number, number]
interface Frame {
  farm: string
  flight: string
  width: number
  height: number
  boxes: Box[]
}

function invalid(): never { throw new TypeError('Invalid cattle evaluation') }
function digest(value?: string) {
  if (!value || !/^[a-f0-9]{64}$/.test(value)) invalid()
  return value
}
function numberField(value: string | undefined, max: number, min = 0) {
  if (!value || !/^(0|[1-9][0-9]*)$/.test(value)) invalid()
  return int(Number(value), min, max)
}

// A frame with no boxes must still be declared. Missing work cannot score as empty.
function parse(source: string, role: 'labels' | 'predictions') {
  if (typeof source !== 'string' || Buffer.byteLength(source) > herdByteLimit || /[^\x20-\x7e\r\n]/.test(source)) invalid()
  const lines = source.replaceAll('\r\n', '\n').replace(/\n$/, '').split('\n', 2 + 256 * 129)
  const header = lines[0]!.split(',')
  if (header[0] !== 'cattle-' + role + '-v1' || header.length !== (role === 'labels' ? 3 : 7)) invalid()
  const [, kind, count] = header
  if (kind !== 'synthetic' && kind !== 'benchmark' && kind !== 'field') invalid()
  const length = numberField(count, 256, 1)
  const method = role === 'labels' ? null : {
    modelSha256: digest(header[3]), preprocessingSha256: digest(header[4]),
    mergeSha256: digest(header[5]), thresholdMillionths: numberField(header[6], 1000000),
  }
  const frames = new Map<string, Frame>()
  let cursor = 1
  for (let i = 0; i < length; i++) {
    const fields = lines[cursor++]?.split(',')
    if (fields?.length !== 7 || fields[0] !== 'complete') invalid()
    const key = digest(fields[3])
    if (frames.has(key)) invalid()
    const width = numberField(fields[4], 16384, 2), height = numberField(fields[5], 16384, 2)
    const size = numberField(fields[6], 128)
    const boxes: Box[] = []
    for (let j = 0; j < size; j++) {
      const row = lines[cursor++]?.split(',')
      if (row?.length !== 4) invalid()
      const left = numberField(row[0], width * 1000), top = numberField(row[1], height * 1000)
      boxes.push([left, top, numberField(row[2], width * 1000, left + 1), numberField(row[3], height * 1000, top + 1)])
    }
    frames.set(key, { farm: id(fields[1]), flight: id(fields[2]), width, height, boxes })
  }
  if (cursor !== lines.length) invalid()
  return { kind, frames, method }
}

function centre([x, y, u, v]: Box, [l, t, r, b]: Box) {
  return 2 * l <= x + u && x + u <= 2 * r && 2 * t <= y + v && y + v <= 2 * b
}

// Integer thousandths of a pixel. Even twice the largest intersection fits exactly.
function overlap([x, y, u, v]: Box, [l, t, r, b]: Box) {
  const intersection = Math.max(0, Math.min(u, r) - Math.max(x, l)) * Math.max(0, Math.min(v, b) - Math.max(y, t))
  return intersection * 2 >= (u - x) * (v - y) + (r - l) * (b - t) - intersection
}

// Reassign previous suggestions along augmenting paths so crowded boxes cannot
// lose a match just because a more flexible suggestion happened to appear first.
function match(predictions: Box[], labels: Box[], accepts: (prediction: Box, label: Box) => boolean) {
  const edges = predictions.map(p => labels.flatMap((l, j) => accepts(p, l) ? [j] : []))
  const owner = labels.map(() => -1)
  function assign(i: number, seen: Set<number>): boolean {
    for (const j of edges[i]!) {
      if (seen.has(j)) continue
      seen.add(j)
      if (owner[j] === -1 || assign(owner[j]!, seen)) {
        owner[j] = i
        return true
      }
    }
    return false
  }
  predictions.forEach((_, i) => assign(i, new Set()))
  const matched = owner.filter(i => i >= 0).length
  return { matched, missed: labels.length - matched, extra: predictions.length - matched,
    predictionByLabel: owner.map(i => i === -1 ? null : i) }
}

export function scoreHerdBoxes(labelsCsv: string, predictionsCsv: string) {
  const truth = parse(labelsCsv, 'labels'), run = parse(predictionsCsv, 'predictions')
  if (truth.kind !== run.kind || truth.frames.size !== run.frames.size) invalid()
  const images = Array.from(truth.frames, ([photoSha256, { farm, flight, width, height, boxes }]) => {
    const frame = run.frames.get(photoSha256)
    if (!frame || frame.width !== width || frame.height !== height || frame.farm !== farm || frame.flight !== flight) invalid()
    const predictions = frame.boxes.length, labels = boxes.length
    return { photoSha256, farm, flight, predictions, labels, countError: predictions - labels,
      centre: match(frame.boxes, boxes, centre), iou50: match(frame.boxes, boxes, overlap) }
  })
  function summary(rows: typeof images) {
    const sum = (get: (row: typeof images[number]) => number) => rows.reduce((n, row) => n + get(row), 0)
    const labels = sum(row => row.labels), predictions = sum(row => row.predictions)
    const zeroLabel = rows.filter(row => !row.labels)
    function rates(metric: 'centre' | 'iou50') {
      const matched = sum(row => row[metric].matched)
      return { matched, missed: labels - matched, extra: predictions - matched,
        precision: predictions ? matched / predictions : null, recall: labels ? matched / labels : null }
    }
    return { frames: rows.length, predictions, labels, zeroLabelFrames: zeroLabel.length,
      suggestionsOnZeroLabelFrames: sum(row => row.labels ? 0 : row.predictions),
      meanAbsoluteCountError: sum(row => Math.abs(row.countError)) / rows.length,
      centre: rates('centre'), iou50: rates('iou50') }
  }
  return {
    profile: 'cattle-box-comparison-v1', source: truth.kind, method: run.method,
    labelsSha256: herdDigest(labelsCsv), predictionsSha256: herdDigest(predictionsCsv),
    total: summary(images), farms: [...new Set(images.map(row => row.farm))].map(farm => ({
      farm, ...summary(images.filter(row => row.farm === farm)),
    })), images, sourceVerified: false, physicalCountVerified: false,
  }
}
