import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runSpawnSync } from './lib/bounded-spawn'
import { checkFieldTargets, checkHeldOutTargets } from '../resources/functions/drone/mapping/field-checks'
import { measurePhotoMarks, photoModel } from '../resources/functions/drone/mapping/photo-marks'
import type { SurveyTarget } from '../resources/functions/drone/mapping/field-checks'
import type { SensorVector } from '../resources/functions/drone/sensors/types'

assert(process.argv.length === 4, 'Supply the pinned source directory and a new private output directory')
const source = resolve(process.argv[2]!), cwd = resolve(process.argv[3]!)
const revision = 'eece33e9ece2ff358a7bdc02e1db6f67925e00c4'
const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
function table(filename: string, expected: string) {
  const bytes = readFileSync(join(source, 'GCP', filename))
  assert.equal(hash(bytes), expected)
  return bytes.toString('utf8').trim().split(/\r?\n/).slice(1)
}

const marks = table('gcp_list.txt', '79af7a75181a22348f0539b7776f8955f530c748c7b6db7259c649e69b26be8d')
  .map((row) => {
    const [lon, lat, height, x, y, name, id] = row.split(/\s+/)
    assert(name && id && lon && lat && height)
    return { name, id, lon, lat, height, x: Number(x), y: Number(y) }
  })
const names = marks.map(m => m.name).sort()
assert.equal(new Set(names).size, 35)
mkdirSync(cwd, { mode: 0o700 })
mkdirSync(join(cwd, 'images'))
mkdirSync(join(cwd, 'sparse'))
// Only marked frames enter the image matcher, even from a full checkout.
const inventory = names.map((name) => {
  const bytes = readFileSync(join(source, 'images', name))
  writeFileSync(join(cwd, 'images', name), bytes, { flag: 'wx' })
  return hash(bytes) + '  ' + name + '\n'
}).join('')
const imagesSha256 = hash(inventory)
assert.equal(imagesSha256, '4db723b4c42c5a37fb67975fed11128009a9ddcda00a497ae846b80568d9a775')
function colmap(...args: string[]) {
  const result = runSpawnSync('colmap', args, {
    cwd, encoding: 'utf8', timeout: 1800000, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '2' },
  })
  if (result.error) throw result.error
  assert.equal(result.status, 0, `colmap ${args[0] ?? ''} failed with status=${result.status} signal=${result.signal ?? 'none'}`)
  return result.stdout ?? ''
}
const version = colmap('-h').split('\n')[0]!
assert.match(version, /^COLMAP 3\.10\b/)
const db = ['--database_path', 'survey.db']
const images = ['--image_path', 'images', ...db]
colmap('feature_extractor', ...images, '--ImageReader.camera_model', 'SIMPLE_RADIAL', '--ImageReader.single_camera', '1',
  '--SiftExtraction.use_gpu', '0', '--SiftExtraction.num_threads', '2', '--SiftExtraction.max_image_size', '2048', '--SiftExtraction.max_num_features', '4096')
colmap('exhaustive_matcher', ...db, '--SiftMatching.use_gpu', '0', '--SiftMatching.num_threads', '2')
colmap('mapper', ...images, '--output_path', 'sparse', '--Mapper.num_threads', '2')

// Never merge disconnected models or choose a model by its ground residuals.
assert.deepEqual(readdirSync(join(cwd, 'sparse')), ['0'], 'Expected one connected model')
colmap('model_converter', '--input_path', 'sparse/0', '--output_path', 'sparse/0', '--output_type', 'TXT')
const data = (file: string) => readFileSync(join(cwd, 'sparse/0', file), 'utf8')
const photos = photoModel(data('cameras.txt'), data('images.txt'))
assert.equal(photos.width, 5472)
assert.equal(photos.height, 3648)
assert.equal(photos.poses.size, names.length, 'Incomplete photo registration')

// Fit in the published local projected metres. Each group of seven image
// marks gives one target and one vote, irrespective of the number of matches.
const targets: SurveyTarget[] = []
const markErrors = []
for (const row of table('latlon-easting_northing.csv', '6011ccab0b98e719c3cc0bc734177d5672c25a2cfffa25b5ab46996ef7a19d6f')) {
  const [id, east, north, height, lon, lat] = row.split(';')
  assert(id)
  const group = marks.filter(m => m.id === id)
  assert.equal(group.length, 7)
  assert(group.every(m => m.lon === lon && m.lat === lat && m.height === height))
  const { point: model, rmsPx, maxPx } = measurePhotoMarks(photos, group)
  markErrors.push({ id, rmsPx, maxPx })
  const reference: SensorVector = [Number(east), Number(north), Number(height)]
  targets.push({ id, model, reference })
}
assert.equal(targets.length, 5)
const isReserved = (t: SurveyTarget) => t.id === '3' || t.id === '4'
const split = checkHeldOutTargets(targets.filter(t => !isReserved(t)), targets.filter(isReserved))
const offsets = split.checks.residuals.map(({ id, horizontalM, upM }) => ({ id, horizontalM, upM }))
writeFileSync(join(cwd, 'offsets.json'), JSON.stringify(offsets, null, 2) + '\n', { flag: 'wx' })
const report = {
  evidence: 'published-image-marks', revision, imagesSha256, version, registered: photos.poses.size,
  controlsPerFold: 4, checkLocations: targets.length, independentFarmValidation: false, markErrors,
  ...checkFieldTargets(targets),
}
writeFileSync(join(cwd, 'checks.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
console.log(JSON.stringify(report))
