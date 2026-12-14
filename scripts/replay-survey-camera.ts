import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createImageData, encode } from 'ts-images'
import { writeCompletedArtifact } from '../resources/functions/artifacts/completed-directory'
import { replaySurveyCamera } from '../resources/functions/drone/drivers/survey-replay'
import { mapSurveyReplay } from '../resources/functions/drone/drivers/survey-map'
import { syntheticSurveyLane } from '../resources/functions/drone/drivers/arducopter-survey'

export async function exportSurveyReplay(directory: string) {
  const source = await Bun.file(new URL('../docs/arducopter-sitl-survey-pass.json', import.meta.url)).text()
  const run = JSON.parse(source)
  assert.equal(run.evidence, 'arducopter-sitl-guided-survey-pass')
  assert.deepEqual(run.lane, syntheticSurveyLane())
  assert.equal(run.observations.trace.length, run.observations.samples)
  assert.equal(run.photosCaptured, 0)
  assert.equal(run.hardwareValidated, false)
  const { images, ...metadata } = replaySurveyCamera(run.observations.trace)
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
  const outputs = layers.map(({ path, contents }) => ({ path, sha256: createHash('sha256').update(contents).digest('hex') }))
  const manifest = { version: 2, map: { ...map.summary, outputs }, ...metadata, sourceSha256: createHash('sha256').update(source).digest('hex'), images: photos }
  const artifact = await writeCompletedArtifact(directory, [...files, ...layers], JSON.stringify(manifest, null, 2) + '\n', { directories: ['images'] })
  return { ...artifact, source: metadata.source, images: photos.length }
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error('Expected a new output directory')
  console.log(JSON.stringify(await exportSurveyReplay(process.argv[2]!)))
}
