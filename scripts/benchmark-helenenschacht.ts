import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { checkFieldTargets, fieldRay, intersectFieldRays } from '../resources/functions/drone/mapping/field-checks'
import { rotateBodyToNed } from '../resources/functions/drone/estimation/frames'
import type { Quaternion } from '../resources/functions/drone/estimation/frames'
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
  return execFileSync('colmap', args, {
    cwd, encoding: 'utf8', timeout: 1800000, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '2' },
  })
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
const data = (file: string) => readFileSync(join(cwd, 'sparse/0', file), 'utf8').split(/\r?\n/).filter(line => !line.startsWith('#'))
const cameras = data('cameras.txt').filter(Boolean)
assert.equal(cameras.length, 1)
const fields = cameras[0]!.split(/\s+/)
assert.deepEqual(fields.slice(0, 4), ['1', 'SIMPLE_RADIAL', '5472', '3648'])
assert.equal(fields.length, 8)
const camera: [number, number, number, number] = [Number(fields[4]), Number(fields[5]), Number(fields[6]), Number(fields[7])]
const rays = new Map<string, ReturnType<typeof fieldRay>>()
const rotations = new Map<string, Quaternion>()
const rows = data('images.txt')
for (let i = 0; i < rows.length && rows[i]; i += 2) {
  const pose = rows[i]!.trim().split(/\s+/)
  const mark = marks.find(m => m.name === pose[9])
  assert(mark && pose[8] === '1' && pose.length === 10 && !rays.has(mark.name))
  const p = pose.map(Number)
  const rotation: Quaternion = [p[1]!, p[2]!, p[3]!, p[4]!]
  rays.set(mark.name, fieldRay(camera, rotation, [p[5]!, p[6]!, p[7]!], [mark.x, mark.y]))
  rotations.set(mark.name, rotation)
}
assert.equal(rays.size, names.length, 'Incomplete photo registration')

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
  const model = intersectFieldRays(group.map(m => rays.get(m.name)!))
  const pixels = group.map((m) => {
    const centre = rays.get(m.name)!.centre
    const [x, y, z] = rotateBodyToNed(rotations.get(m.name)!, [model[0] - centre[0], model[1] - centre[1], model[2] - centre[2]])
    assert(z > 0)
    const [f, cx, cy, k] = camera
    const factor = f * (1 + k * (x * x + y * y) / (z * z)) / z
    return Math.hypot(x * factor + cx - m.x, y * factor + cy - m.y)
  })
  assert(pixels.every(Number.isFinite))
  markErrors.push({ id, rmsPx: Math.hypot(...pixels) / Math.sqrt(pixels.length), maxPx: Math.max(...pixels) })
  const reference: SensorVector = [Number(east), Number(north), Number(height)]
  targets.push({ id, model, reference })
}
assert.equal(targets.length, 5)
const report = {
  evidence: 'published-image-marks', revision, imagesSha256, version, registered: rays.size,
  controlsPerFold: 4, checkLocations: targets.length, independentFarmValidation: false, markErrors,
  ...checkFieldTargets(targets),
}
writeFileSync(join(cwd, 'checks.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
console.log(JSON.stringify(report))
