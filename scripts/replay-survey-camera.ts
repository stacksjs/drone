import { join } from 'node:path'
import { readMissionFile } from '../resources/functions/drone/missions/files'
import { replaySurveyPairs } from '../resources/functions/drone/drivers/survey-campaign'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createImageData, encode } from 'ts-images'
import { writeCompletedArtifact } from '../resources/functions/artifacts/completed-directory'
import { replaySurveyCamera } from '../resources/functions/drone/drivers/survey-replay'
import { mapSurveyReplay } from '../resources/functions/drone/drivers/survey-map'
import { syntheticSurveyLane } from '../resources/functions/drone/drivers/arducopter-survey'

function singleLane(source: string) {
  const run = JSON.parse(source)
  assert.equal(run.evidence, 'arducopter-sitl-guided-survey-pass')
  assert.deepEqual(run.lane, syntheticSurveyLane())
  assert.equal(run.observations.trace.length, run.observations.samples)
  assert.equal(run.photosCaptured, 0)
  assert.equal(run.hardwareValidated, false)
  return replaySurveyCamera(run.observations.trace)
}

async function readPairs(folder: string) {
  const rows = []
  for (let i = 1; i <= 12; i++) {
    const raw = await readMissionFile(join(folder, 'pair-' + i + '.json'), { maxBytes: 131072 })
    rows.push(JSON.stringify(JSON.parse(raw)))
  }
  return '[\n' + rows.join(',\n') + '\n]\n'
}

export async function exportSurveyReplay(directory: string, crosshatch = false, folder?: string) {
  if (folder !== undefined && !crosshatch) throw new Error('Pair input requires crosshatch mode')
  const filename = crosshatch ? 'arducopter-sitl-crosshatch.json' : 'arducopter-sitl-survey-pass.json'
  const source = folder !== undefined ? await readPairs(folder) : await Bun.file(new URL('../docs/' + filename, import.meta.url)).text()
  const { images, ...metadata } = crosshatch ? replaySurveyPairs(JSON.parse(source)) : singleLane(source)
  const { width, height } = metadata.calibration.output
  const files = [], photos = []
  for (const { rgba, ...image } of images) {
    const raster = createImageData(width, height, { hasAlpha: true, bitDepth: 8 })
    raster.data.set(rgba)
    const contents = await encode(raster, 'png')
    const path = 'images/model-' + String(image.sequence).padStart(3, '0') + '.png'
    files.push({ path, contents })
    photos.push({ ...image, path, sha256: createHash('sha256').update(contents).digest('hex') })
  }
  const map = mapSurveyReplay(images)
  const raster = createImageData(map.summary.width, map.summary.height, { hasAlpha: true, bitDepth: 8 })
  raster.data.set(map.rgba)
  const layers = [
    { path: 'field.png', contents: await encode(raster, 'png') },
    { path: 'field.pgw', contents: map.world },
    { path: 'sources.csv', contents: map.sources },
    { path: 'gaps.geojson', contents: JSON.stringify(map.gaps, null, 2) + '\n' },
  ]
  if (crosshatch) layers.push({ path: 'crosshatch.json', contents: source })
  const outputs = layers.map(({ path, contents }) => ({ path, sha256: createHash('sha256').update(contents).digest('hex') }))
  const manifest = { version: 2, map: { ...map.summary, outputs }, ...metadata, sourceSha256: createHash('sha256').update(source).digest('hex'), images: photos }
  const artifact = await writeCompletedArtifact(directory, [...files, ...layers], JSON.stringify(manifest, null, 2) + '\n', { directories: ['images'] })
  return { ...artifact, source: metadata.source, images: photos.length }
}

if (import.meta.main) {
  const crosshatch = [4, 5].includes(process.argv.length) && process.argv[3] === '--crosshatch'
  if (!crosshatch && process.argv.length !== 3) throw new Error('Expected a new output directory')
  console.log(JSON.stringify(await exportSurveyReplay(process.argv[2]!, crosshatch, process.argv[4])))
}
