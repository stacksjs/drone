import { dirname, join } from 'node:path'
import { createImageData, encode } from 'ts-images'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { indexGeoTiff } from '../mapping/geotiff'
import { readBytes } from '../mapping/photo'
import { isWgs84UtmCrs } from '../mapping/utm'
import { parseJsonSafe } from '../shared/browser-files'
import { collectGarbageIfAvailable } from '../shared/gc'
import { indexBlocks } from './index-blocks'
import { id, int, record } from './patrol-input'
import { pestHash } from './pests'
import { vegetationIndex } from './radiometry'

function invalid(): never { throw new TypeError('Invalid paired index raster') }
function number(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid()
  return value
}

async function readIndex(metadata: string) {
  const input = await readBytes(metadata, 8192, 1)
  const raw = parseJsonSafe(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(input), invalid)
  const rectangular = !!raw && typeof raw === 'object' && (raw as { profile?: unknown }).profile === 'paired-index-f32le-v2'
  const data = record(raw, 'profile source visit grid bands width height crs westM northM pitchM noData redSha256 nirSha256'
    + (rectangular ? ' rowPitchM' : ''))
  const { source, crs } = data
  const width = int(data.width, 1, 16384), height = int(data.height, 1, 16384), size = width * height
  const westM = number(data.westM), northM = number(data.northM), pitchM = number(data.pitchM)
  const rowPitchM = rectangular ? number(data.rowPitchM) : pitchM
  const rawNoData = number(data.noData), noData = Math.fround(rawNoData), visit = id(data.visit)
  if (noData !== rawNoData) invalid()
  if ((!rectangular && data.profile !== 'paired-index-f32le-v1') || data.grid !== 'declared-registered-north-up' || data.bands !== 'declared-common-linear-scale'
    || (source !== 'benchmark' && source !== 'field' && source !== 'synthetic')
    || !isWgs84UtmCrs(crs)
    || size > 8000000 || pitchM < 0.001 || pitchM > 100 || westM < 100000 || westM + pitchM * width > 900000
    || northM > 10000000 || rowPitchM < 0.001 || rowPitchM > 100 || northM - rowPitchM * height < 0 || !Number.isFinite(noData) || noData >= 0) invalid()
  async function band(name: string, digest: unknown) {
    const bytes = await readBytes(join(dirname(metadata), name), size * 4, size * 4)
    if (pestHash(bytes) !== digest) invalid()
    return bytes
  }
  const red = await band('red.f32', data.redSha256), nir = await band('nir.f32', data.nirSha256)
  // Compute NDVI in-place into the red buffer to avoid a third 32 MiB allocation on Pi 5.
  const values = red
  let observed = 0, redOnlyMissing = 0, nirOnlyMissing = 0, bothMissing = 0, dark = 0
  let min = Infinity, max = -Infinity, sum = 0
  for (let i = 0; i < values.length; i += 4) {
    const r = red.readFloatLE(i), n = nir.readFloatLE(i)
    if (!Number.isFinite(r) || !Number.isFinite(n) || (r < 0 && r !== noData) || (n < 0 && n !== noData)) invalid()
    let index: number | null = null
    if (r === noData && n === noData) bothMissing++
    else if (r === noData) redOnlyMissing++
    else if (n === noData) nirOnlyMissing++
    else {
      index = vegetationIndex(r, n)
      if (index === null) dark++
    }
    if (index !== null) {
      index = Math.fround(index)
      observed++
      min = Math.min(min, index)
      max = Math.max(max, index)
      sum += index
    }
    values.writeFloatLE(index ?? NaN, i)
  }
  if (!observed) invalid()
  const grid = { source, visit, crs, width, height, westM, northM, pitchM, ...(rectangular && { rowPitchM }) }
  const stats = { observed, unknown: size - observed, redOnlyMissing, nirOnlyMissing, bothMissing, dark,
    observedM2: observed * (pitchM * rowPitchM), min, max, mean: sum / observed }
  return { input, grid, values, stats, rowPitchM, red: data.redSha256, nir: data.nirSha256 }
}

type Visit = Awaited<ReturnType<typeof readIndex>>

function raster(visit: Visit, values: Buffer) {
  const { width, height, westM, northM, pitchM, crs } = visit.grid
  return indexGeoTiff({ width, height, samplesPerSide: 1, westMm: westM * 1000, northMm: northM * 1000,
    cellMm: pitchM * 1000, rowMm: visit.rowPitchM * 1000, crs }, values)
}

function compareInPlace(current: Visit, previous: Visit) {
  const { grid, rowPitchM, values } = current
  if (grid.visit === previous.grid.visit || (current.red === previous.red && current.nir === previous.nir)
    || rowPitchM !== previous.rowPitchM || (['source', 'crs', 'width', 'height', 'pitchM', 'westM', 'northM'] as const)
      .some(key => grid[key] !== previous.grid[key])) invalid()
  let observed = 0, baselineOnly = 0, currentOnly = 0, neither = 0
  let before = 0, after = 0, sum = 0, min = Infinity, max = -Infinity
  for (let i = 0; i < values.length; i += 4) {
    const a = previous.values.readFloatLE(i), b = values.readFloatLE(i)
    const difference = Math.fround(b - a)
    values.writeFloatLE(difference, i)
    if (Number.isNaN(a)) {
      if (Number.isNaN(b)) neither++
      else currentOnly++
    }
    else if (Number.isNaN(b)) baselineOnly++
    else {
      observed++
      before += a
      after += b
      sum += difference
      min = Math.min(min, difference)
      max = Math.max(max, difference)
    }
  }
  if (!observed) invalid()
  return { values, stats: {
    observed, unknown: baselineOnly + currentOnly + neither, baselineOnly, currentOnly, neither,
    observedM2: observed * (grid.pitchM * rowPitchM), min, max, mean: sum / observed,
    baselineMean: before / observed, currentMean: after / observed, baselineVisit: previous.grid.visit,
    baselineSha256: pestHash(previous.input), inputSha256: pestHash(current.input), comparableConditionsVerified: false,
  } }
}

export async function writeIndexMap(metadata: string, destination: string, blocks?: string, baseline?: string) {
  const current = await readIndex(metadata)
  let previous = baseline === undefined ? undefined : await readIndex(baseline)
  const baselineInput = previous?.input
  const delta = previous ? compareInPlace(current, previous) : undefined
  previous = undefined
  const { input, grid } = current
  const values = delta?.values ?? current.values
  if (delta && values.length > 4 * 1024 * 1024) collectGarbageIfAvailable()
  let preview: ReturnType<typeof createImageData> | undefined = createImageData(grid.width, grid.height, { hasAlpha: true, bitDepth: 8 })
  const out = preview.data
  if (delta) {
    for (let i = 0; i < values.length; i += 4) writeChangeColour(out, i, values.readFloatLE(i))
  }
  else {
    for (let i = 0; i < values.length; i += 4) writeIndexColour(out, i, values.readFloatLE(i))
  }
  const pngBytes = await encode(preview, 'png')
  preview = undefined
  if (values.length > 4 * 1024 * 1024) collectGarbageIfAvailable()
  // Partition blocks before allocating the GeoTIFF copy so they do not overlap at peak RAM.
  const partition = blocks === undefined ? undefined : indexBlocks(blocks, values, {
    ...grid, inputSha256: pestHash(input),
    change: delta?.stats,
  })
  const entries = [
    { path: 'input.json', contents: input }, { path: delta ? 'change.tif' : 'index.tif', contents: raster(current, values) },
    { path: 'preview.png', contents: pngBytes },
  ]
  if (baselineInput) entries.push({ path: 'baseline.json', contents: baselineInput })
  if (partition) entries.push({ path: 'blocks.svg', contents: partition.preview }, { path: 'blocks.geojson', contents: partition.contents })
  const report = {
    profile: delta ? 'external-ndvi-change-v1' : 'external-ndvi-v1', ...grid, ...(delta?.stats ?? current.stats),
    physicalCalibrationVerified: false, registrationVerified: false, agronomicInference: false,
    ...(partition && { blocks: partition.summary }),
    files: entries.map(entry => ({ path: entry.path, bytes: entry.contents.length, sha256: pestHash(entry.contents) })),
  }
  const manifest = JSON.stringify(report) + '\n'
  await writeCompletedArtifact(destination, entries, manifest, { owned: true })
  return { ...report, manifestSha256: pestHash(manifest) }
}

function writeIndexColour(out: Uint8Array | Uint8ClampedArray, offset: number, value: number) {
  if (!Number.isFinite(value)) { out[offset] = 38; out[offset + 1] = 38; out[offset + 2] = 38; out[offset + 3] = 255; return }
  const t = Math.max(0, Math.min(1, (value + 1) / 2))
  out[offset] = Math.round(220 * (1 - t))
  out[offset + 1] = Math.round(40 + 180 * t)
  out[offset + 2] = Math.round(55 + 60 * (1 - Math.abs(2 * t - 1)))
  out[offset + 3] = 255
}

// Fixed diverging scale. Saturation begins at +/-0.5. TIFF values remain unclipped.
function writeChangeColour(out: Uint8Array | Uint8ClampedArray, offset: number, value: number) {
  if (!Number.isFinite(value)) { out[offset] = 38; out[offset + 1] = 38; out[offset + 2] = 38; out[offset + 3] = 255; return }
  const t = Math.min(1, Math.abs(value) * 2)
  const r = value < 0 ? 129 : 19, g = value < 0 ? 59 : 89, b = value < 0 ? 30 : 73
  out[offset] = Math.round(245 + t * (r - 245))
  out[offset + 1] = Math.round(245 + t * (g - 245))
  out[offset + 2] = Math.round(245 + t * (b - 245))
  out[offset + 3] = 255
}
