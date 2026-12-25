import assert from 'node:assert/strict'
import { runSpawnSync as spawnSync } from './lib/bounded-spawn'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pestHash } from '../resources/functions/drone/agriculture/pests'
import { payloadJson } from '../resources/functions/drone/payloads/bench'
import { sharedHomeSurvey } from './qualify-farm-optics'
import { fullStillFixture } from './qualify-full-still'
import { makeVisit } from './qualify-visit-archive'

// Exercise indexing, receipt checks and copying. The same synthetic scene
// is encoded once. Neither camera cadence nor media throughput is measured.
const root = mkdtempSync(join(tmpdir(), 'check-captures-'))
try {
  const source = join(root, 'source'), held = join(root, 'held'), output = join(root, 'archive')
  mkdirSync(held)
  const survey = sharedHomeSurvey('twelve-loaded')
  const flights = Array.from({ length: survey.packs }, (_, i) => ({
    flight: i + 1, directories: Array.from({ length: 20 }, (_, j) => 'photo-' + (i * 20 + j)),
  }))
  assert.equal(survey.photos, 480)
  assert.equal(survey.packs, 24)
  const text = JSON.stringify({ profile: 'imx500-schedule-v1', flights, calibrationSha256: pestHash(JSON.stringify(fullStillFixture())) })
  const { frames } = await makeVisit(source, survey.photos)
  const schedule = join(source, 'schedule.json')
  writeFileSync(schedule, text)
  for (const { directory, manifestSha256 } of frames) {
    const target = join(source, directory), corrected = join(target, 'corrected')
    const manifest = join(corrected, 'manifest.json'), saved = JSON.parse(readFileSync(manifest, 'utf8'))
    writeFileSync(target + '.receipt.json', payloadJson({
      directory: target, image: join(target, 'capture.jpg'), manifest: join(target, 'capture.json'), sha256: saved.jpegSha256,
      corrected: { directory: corrected, manifest, image: join(corrected, 'image.png'), manifestSha256, ...saved },
    }))
  }
  Bun.gc(true)
  function moveBatch(from: string, to: string) {
    for (const directory of flights[15]!.directories)
      for (const name of [directory, directory + '.receipt.json']) renameSync(join(from, name), join(to, name))
  }
  function run(args: string[], expected = 0) {
    const result = spawnSync(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', ...args], { encoding: 'utf8', timeout: 180000 })
    if (result.error) throw result.error
    assert.equal(result.status, expected, result.stderr)
    return JSON.parse(result.stdout)
  }
  const args = ['mapping:check-captures', schedule, pestHash(text), '--archive', output]
  moveBatch(source, held)
  const incomplete = run(args, 1)
  assert.equal(incomplete.verified, 460)
  assert.deepEqual(incomplete.problems, flights[15]!.directories.map((directory, i) => ({ flight: 16, slot: i + 1, directory, status: 'absent' })))
  assert(!existsSync(output))
  moveBatch(held, source)
  const complete = run(args)
  assert.equal(complete.verified, 480)
  assert.equal(complete.archive.count, 480)
  const verified = run(['mapping:verify-visit', output, complete.archive.manifestSha256])
  assert.equal(verified.count, 480)
  console.log(JSON.stringify({ source: 'synthetic', withheld: incomplete.problems.length,
    flight: 16, verified: verified.count, sourceBytes: verified.sourceBytes, physicalAccuracyVerified: verified.physicalAccuracyVerified }))
}
finally { rmSync(root, { recursive: true, force: true }) }
