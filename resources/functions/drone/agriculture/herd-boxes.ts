import { splitStrictAsciiLines } from '../shared/browser-files'
import { auditHerdOriginals } from './herd-originals'
import { herdByteLimit, herdDigest } from './herd'
import { checkTrialMethod, digest, numberField, trialMethod } from './herd-trial'
import { id } from './patrol-input'

type Box = [number, number, number, number]
interface Frame {
  farm: string
  flight: string
  width: number
  height: number
  boxes: Box[]
}

function invalid(): never { throw new TypeError('Invalid cattle evaluation') }
// A frame with no boxes must still be declared. Missing work cannot score as empty.
function parse(source: string, role: 'labels' | 'predictions') {
  const lines = splitStrictAsciiLines(source, herdByteLimit, invalid, 2 + 256 * 129)
  const header = lines[0]!.split(',')
  if (header[0] !== 'cattle-' + role + '-v1' || header.length !== (role === 'labels' ? 3 : 7)) invalid()
  const [, kind, count] = header
  if (kind !== 'synthetic' && kind !== 'benchmark' && kind !== 'field') invalid()
  const length = numberField(count, 256, 1)
  const method = role === 'labels' ? null : trialMethod(header.slice(3))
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

// Starting from unmatched boxes on one side, follow candidate edges and
// return through the other side's assigned partner. Flipping such a path
// moves the unmatched endpoint without changing the maximum match count.
// Conversely the difference between two maximum assignments decomposes
// into cycles and even paths, so every possible unmatched endpoint is reached.
function reviewLocations(boxes: Box[], edges: number[][], partner: number[], opposite: number[]) {
  const pending = partner.flatMap((peer, index) => peer < 0 ? [index] : [])
  const reached = new Set(pending)
  for (let cursor = 0; cursor < pending.length; cursor++) {
    for (const peer of edges[pending[cursor]!]!) {
      const next = opposite[peer]!
      if (next >= 0 && !reached.has(next)) {
        reached.add(next)
        pending.push(next)
      }
    }
  }
  return boxes.flatMap((box, index) => reached.has(index)
    ? [{ index, boxMilliPx: box, reason: edges[index]!.length ? 'contested' : 'no-partner' }]
    : [])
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
  const reverse = labels.map(() => [] as number[])
  edges.forEach((candidates, i) => candidates.forEach(j => reverse[j]!.push(i)))
  const assigned = predictions.map(() => -1)
  owner.forEach((i, j) => { if (i >= 0) assigned[i] = j })
  const matched = owner.filter(i => i >= 0).length
  return { matched, missed: labels.length - matched, extra: predictions.length - matched,
    predictionByLabel: owner.map(i => i === -1 ? null : i),
    review: {
      labels: reviewLocations(labels, reverse, owner, assigned),
      predictions: reviewLocations(predictions, edges, assigned, owner),
    } }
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

// A label-free inventory is reviewed before reading the detector return.
// Flight IDs are global within an inventory, including across farms.
function parseSplit(csv: string, withOriginals: boolean) {
  const lines = splitStrictAsciiLines(csv, herdByteLimit, invalid, 8194)
  const header = lines[0]!.split(',')
  const kind = header[1]
  if (header.length !== 4 || (withOriginals ? !['cattle-split-v2', 'cattle-split-v3'].includes(header[0]!) : header[0] !== 'cattle-split-v1')
    || (kind !== 'synthetic' && kind !== 'benchmark' && kind !== 'field')
    || numberField(header[2], 8192, 3) !== lines.length - 1) invalid()
  const protocolSha256 = digest(header[3])
  const roles = ['train', 'tune', 'test'] as const
  const photos = new Map<string, { width: number, height: number }>()
  const originals = []
  const farms = new Map<string, string>()
  const flights = new Map<string, string>()
  const reusedFarms = new Set<string>()
  let unresolvedPhotos = 0
  const test = new Map<string, Omit<Frame, 'boxes'>>()
  const concerns = new Set<string>()
  const counts = { train: 0, tune: 0, test: 0 }
  for (const line of lines.slice(1)) {
    const fields = line.split(',')
    const role = fields[0]
    if (fields.length !== 6 || (role !== 'train' && role !== 'tune' && role !== 'test')) invalid()
    const farm = id(fields[1]), flight = id(fields[2]), photo = digest(fields[3])
    const width = numberField(fields[4], 16384, 2), height = numberField(fields[5], 16384, 2)
    counts[role]++
    if (farm === 'unknown' || flight === 'unknown') {
      unresolvedPhotos++
      concerns.add('unresolved-origin')
    }
    const priorPhoto = photos.get(photo)
    if (priorPhoto) {
      if (priorPhoto.width !== width || priorPhoto.height !== height) invalid()
      concerns.add('repeated-photo')
    }
    else {
      photos.set(photo, { width, height })
      if (withOriginals) originals.push({ photo, width, height })
    }
    if (farm !== 'unknown') {
      if (farms.has(farm) && farms.get(farm) !== role) {
        reusedFarms.add(farm)
        concerns.add('farm-in-multiple-groups')
      }
      farms.set(farm, role)
    }
    if (flight !== 'unknown') {
      if (flights.has(flight) && flights.get(flight) !== farm + '/' + role) concerns.add('conflicting-flight')
      flights.set(flight, farm + '/' + role)
    }
    if (role === 'test') test.set(photo, { farm, flight, width, height })
  }
  if (roles.some(role => !counts[role]) || counts.test > 256) invalid()
  const inventorySha256 = herdDigest(csv)
  const report = {
    profile: 'cattle-split-review-v1', source: kind, inventorySha256, protocolSha256,
    counts, namedFarms: farms.size, namedFlights: flights.size, unresolvedPhotos,
    farmsInMultipleGroups: reusedFarms.size, concerns: [...concerns],
    declarationsVerified: false, trainingHistoryVerified: false, fieldAcceptanceVerified: false,
  }
  function bindPredictions(expectedInventory: string, predictions: string) {
    if (concerns.size || expectedInventory !== inventorySha256) invalid()
    const run = parse(predictions, 'predictions')
    if (run.kind !== kind || test.size !== run.frames.size) invalid()
    for (const [photo, expected] of test) {
      const actual = run.frames.get(photo)
      if (!actual || actual.farm !== expected.farm || actual.flight !== expected.flight
        || actual.width !== expected.width || actual.height !== expected.height) invalid()
    }
    return { ...report, predictionsSha256: herdDigest(predictions), method: run.method }
  }
  return { report, bindPredictions, originals, requiresCriteria: header[0] === 'cattle-split-v3' }
}

export function reviewHerdSplit(csv: string) {
  const { report, bindPredictions } = parseSplit(csv, false)
  return { report, bindPredictions, criteria: undefined }
}

export async function reviewHerdOriginals(csv: string, directory: string) {
  const split = parseSplit(csv, true)
  const evidence = await auditHerdOriginals(directory, split.report.protocolSha256, split.originals, split.requiresCriteria)
  const concerns = [...split.report.concerns]
  if (evidence.repeatedPixelFrames) concerns.push('repeated-pixels')
  const report = { ...split.report, profile: split.requiresCriteria ? 'cattle-split-review-v3' : 'cattle-split-review-v2', concerns, ...evidence }
  function bindPredictions(expectedInventory: string, predictions: string, expectedPixels?: string) {
    if (evidence.repeatedPixelFrames || expectedPixels !== evidence.pixelsSha256) invalid()
    const bound = split.bindPredictions(expectedInventory, predictions)
    if (evidence.criteria) checkTrialMethod(evidence.criteria, bound.method)
    return { ...bound, ...report }
  }
  return { report, bindPredictions, criteria: evidence.criteria }
}
