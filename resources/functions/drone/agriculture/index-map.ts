import { dirname, join } from 'node:path'
import { createImageData, encode } from 'ts-images'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { indexGeoTiff } from '../mapping/geotiff'
import { readBytes } from '../mapping/photo'
import { indexBlocks } from './index-blocks'
import { id, int, record } from './patrol-input'
import { pestHash } from './pests'
import { indexColour } from './presentation'
import { vegetationIndex } from './radiometry'

function invalid(): never { throw new TypeError('Invalid paired index raster') }
function number(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid()
  return value
}

export async function writeIndexMap(metadata: string, destination: string, blocks?: string) {
  const input = await readBytes(metadata, 8192, 1)
  const data = record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(input)),
    'profile source visit grid bands width height crs westM northM pitchM noData redSha256 nirSha256')
  const { source, crs } = data
  const width = int(data.width, 1, 16384), height = int(data.height, 1, 16384), size = width * height
  const westM = number(data.westM), northM = number(data.northM), pitchM = number(data.pitchM)
  const noData = Math.fround(number(data.noData)), visit = id(data.visit)
  if (data.profile !== 'paired-index-f32le-v1' || data.grid !== 'declared-registered-north-up' || data.bands !== 'declared-common-linear-scale'
    || (source !== 'benchmark' && source !== 'field' && source !== 'synthetic')
    || typeof crs !== 'string' || !/^EPSG:32[67](0[1-9]|[1-5][0-9]|60)$/.test(crs)
    || size > 8000000 || pitchM < 0.001 || pitchM > 100 || westM < 100000 || westM + pitchM * width > 900000
    || northM > 10000000 || northM - pitchM * height < 0 || !Number.isFinite(noData) || noData >= 0) invalid()
  async function band(name: string, digest: unknown) {
    const bytes = await readBytes(join(dirname(metadata), name), size * 4, size * 4)
    if (pestHash(bytes) !== digest) invalid()
    return bytes
  }
  const red = await band('red.f32', data.redSha256), nir = await band('nir.f32', data.nirSha256)
  const values = Buffer.alloc(size * 4)
  const preview = createImageData(width, height, { hasAlpha: true, bitDepth: 8 })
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
    preview.data.set(indexColour(index), i)
  }
  if (!observed) invalid()
  const tif = indexGeoTiff({ width, height, samplesPerSide: 1, westMm: westM * 1000, northMm: northM * 1000, cellMm: pitchM * 1000, crs }, values)
  const entries = [
    { path: 'input.json', contents: input }, { path: 'index.tif', contents: tif },
    { path: 'preview.png', contents: await encode(preview, 'png') },
  ]
  const grid = blocks === undefined ? undefined : indexBlocks(blocks, values, {
    source, visit, crs, width, height, westM, northM, pitchM, inputSha256: pestHash(input),
  })
  if (grid) entries.push({ path: 'blocks.svg', contents: grid.preview }, { path: 'blocks.geojson', contents: grid.contents })
  const report = {
    profile: 'external-ndvi-v1', source, visit, crs, width, height, westM, northM, pitchM,
    observed, unknown: size - observed, redOnlyMissing, nirOnlyMissing, bothMissing, dark,
    observedM2: observed * pitchM ** 2, min, max, mean: sum / observed,
    physicalCalibrationVerified: false, registrationVerified: false, agronomicInference: false,
    ...(grid && { blocks: grid.summary }),
    files: entries.map(entry => ({ path: entry.path, bytes: entry.contents.length, sha256: pestHash(entry.contents) })),
  }
  const manifest = JSON.stringify(report) + '\n'
  await writeCompletedArtifact(destination, entries, manifest)
  return { ...report, manifestSha256: pestHash(manifest) }
}
