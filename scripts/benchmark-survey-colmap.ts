import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runSpawnSync } from './lib/bounded-spawn'
import { bearingErrorDeg, colmapIntrinsics, colmapPose, scoreFlatSurvey } from '../resources/functions/drone/mapping/colmap-fixture'
import { writeSurveyDataset } from '../resources/functions/drone/mapping/export'
import { exampleSurveyConfig } from '../resources/functions/drone/mapping/fixtures'
import { simulateSurvey } from '../resources/functions/drone/mapping/runtime'
import type { SurveyCapture } from '../resources/functions/drone/mapping/types'

assert(process.argv.length === 3 && process.argv[2], 'Supply one new private output directory')
const root = resolve(process.argv[2])
mkdirSync(root, { mode: 0o700 })
function run(cwd: string, executable: string, ...args: string[]) {
  const result = runSpawnSync(executable, args, {
    cwd, encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1' },
  })
  if (result.error) throw result.error
  assert.equal(result.status, 0, `${executable} ${args[0] ?? ''} failed with status=${result.status} signal=${result.signal ?? 'none'}`)
  return result.stdout ?? ''
}
const version = run(root, 'colmap', '-h').split('\n')[0]!
assert.match(version, /^COLMAP 3\.10\b/)
const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')

async function benchmark(scale: number) {
  const config = exampleSurveyConfig()
  const camera = config.calibration
  camera.output.width *= scale
  camera.output.height *= scale
  const { width, height } = camera.output
  camera.modeId = '640x480-to-' + width + 'x' + height
  for (const sample of config.heldOut) sample.pixel = [sample.pixel[0] * scale, sample.pixel[1] * scale]
  assert.deepEqual(config.terrain, { downAtOriginM: 0, gradient: [0, 0] })
  const flight = simulateSurvey({ config })
  assert.equal(flight.status, 'completed')
  assert.equal(flight.version, 1)
  const cwd = join(root, String(width))
  mkdirSync(cwd, { mode: 0o700 })
  const dataset = await writeSurveyDataset(join(cwd, 'collection'), flight)
  assert.equal(digest(dataset.manifest), dataset.manifestSha256)
  const manifest = JSON.parse(readFileSync(dataset.manifest, 'utf8'))
  assert.deepEqual(manifest.cameraCalibration, camera)
  const photos: (Pick<SurveyCapture, 'filename' | 'pose'> & { sha256: string })[] = manifest.images
  assert.equal(photos.length, 32)
  for (const photo of photos)
    assert.equal(digest(join(dataset.directory, 'images', photo.filename)), photo.sha256)

  const colmap = (...args: string[]) => run(cwd, 'colmap', ...args)
  const db = ['--database_path', 'survey.db']
  const images = [...db, '--image_path', 'collection/images']
  const params = colmapIntrinsics(camera)
  colmap('feature_extractor', ...images, '--ImageReader.single_camera', '1', '--ImageReader.camera_model', 'OPENCV',
    '--ImageReader.camera_params', params.join(','), '--SiftExtraction.use_gpu', '0', '--SiftExtraction.num_threads', '1')
  const ids = new Map<string, number>()
  const table = run(cwd, 'sqlite3', '-readonly', 'survey.db', 'SELECT image_id,name FROM images ORDER BY image_id;')
  for (const row of table.trim().split('\n')) {
    const [id, name] = row.split('|')
    assert(name && id && /^[1-9]\d*$/.test(id))
    ids.set(name, Number(id))
  }
  assert.equal(ids.size, photos.length)
  const reference = new Map(photos.map(photo => [photo.filename, colmapPose(camera, photo.pose)]))
  function readPoses(path: string) {
    const rows = readFileSync(join(cwd, path, 'images.txt'), 'utf8').split('\n').filter(row => !row.startsWith('#'))
    const poses = new Map<string, ReturnType<typeof colmapPose>>()
    for (let i = 0; i < rows.length && rows[i]; i += 2) {
      const fields = rows[i]!.trim().split(/\s+/)
      const name = fields[9]!
      assert(fields.length === 10 && ids.get(name) === Number(fields[0]) && fields[8] === '1' && !poses.has(name))
      const pose = fields.slice(1, 8).map(Number)
      assert(pose.every(Number.isFinite) && Math.abs(Math.hypot(...pose.slice(0, 4)) - 1) < 1e-8)
      poses.set(name, [pose[0]!, pose[1]!, pose[2]!, pose[3]!, pose[4]!, pose[5]!, pose[6]!])
    }
    assert(poses.size >= 2)
    return poses
  }
  colmap('exhaustive_matcher', ...db, '--SiftMatching.use_gpu', '0', '--SiftMatching.num_threads', '1')
  // Free mapping uses calibrated pixels only. Never inject camera centres here.
  mkdirSync(join(cwd, 'free'))
  colmap('mapper', ...images, '--output_path', 'free', '--Mapper.num_threads', '1',
    '--Mapper.ba_refine_focal_length', '0', '--Mapper.ba_refine_extra_params', '0')
  const freeModels = []
  for (const name of readdirSync(join(cwd, 'free')).sort()) {
    const path = 'free/' + name
    colmap('model_converter', '--input_path', path, '--output_path', path, '--output_type', 'TXT')
    const poses = readPoses(path)
    const errors: number[] = []
    for (const [a, first] of poses) {
      for (const [b, second] of poses) {
        if (a !== b) errors.push(bearingErrorDeg([reference.get(a)!, reference.get(b)!], [first, second]))
      }
    }
    freeModels.push({ registered: [...poses.keys()].sort(), directedPairs: errors.length,
      minBearingErrorDeg: Math.min(...errors), maxBearingErrorDeg: Math.max(...errors) })
  }
  assert(freeModels.length)

  // Fixed-pose triangulation uses the exported estimate, never physics truth.
  const known = join(cwd, 'known')
  mkdirSync(known)
  writeFileSync(join(known, 'cameras.txt'), [1, 'OPENCV', width, height, ...params].join(' ') + '\n')
  writeFileSync(join(known, 'points3D.txt'), '')
  writeFileSync(join(known, 'images.txt'), photos.map(({ filename, pose }) => {
    const id = ids.get(filename)
    assert(id)
    return [id, ...colmapPose(camera, pose), 1, filename].join(' ') + '\n\n'
  }).join(''))
  const guided = []
  for (const angle of [1.5, 5, 10, 20]) {
    const path = 'fixed-' + angle
    mkdirSync(join(cwd, path))
    colmap('point_triangulator', ...images, '--input_path', 'known', '--output_path', path, '--Mapper.num_threads', '1',
      '--Mapper.tri_min_angle', String(angle), '--Mapper.filter_min_tri_angle', String(angle))
    colmap('model_converter', '--input_path', path, '--output_path', path, '--output_type', 'TXT')
    const fitted = readPoses(path)
    assert.equal(fitted.size, photos.length)
    for (const [name, pose] of fitted) {
      const expected = reference.get(name)!
      const sign = pose.slice(0, 4).reduce((sum, x, j) => sum + x * expected[j]!, 0) < 0 ? -1 : 1
      assert(pose.every((x, j) => Math.abs(x - (j < 4 ? sign : 1) * expected[j]!) < 1e-8))
    }
    const points = readFileSync(join(cwd, path, 'points3D.txt'), 'utf8')
    guided.push({ minimumAngleDeg: angle, ...scoreFlatSurvey(points, new Set(ids.values())) })
  }
  return { width, height, images: photos.length, manifestSha256: dataset.manifestSha256, freeModels, guided }
}

const report = { version, evidence: 'synthetic-flat-survey', physicalAccuracyVerified: false, surveys: [await benchmark(1), await benchmark(3)] }
writeFileSync(join(root, 'summary.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
console.log(JSON.stringify(report))
