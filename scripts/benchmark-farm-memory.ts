import assert from 'node:assert/strict'
import { runSpawnSync as spawnSync } from './lib/bounded-spawn'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { checkRegistration, checkSurvey, generateSurvey, height, surveyFiles, width } from './farm-memory-survey'

// Run in a new isolated cgroup. The peak covers this generator, CLI children
// and charged file cache. It is not a measurement of a Pi, OS or CSI buffers.
function memory(field: string) {
  const raw = readFileSync('/sys/fs/cgroup/memory.' + field, 'utf8').trim()
  assert.match(raw, /^\d+$/)
  return Number(raw)
}

assert(process.platform === 'linux' && process.arch === 'arm64' && process.getuid?.() !== 0)
assert(process.argv.length === 4, 'Supply the compiled CLI and examples directory')
const command = resolve(process.argv[2]!), examples = resolve(process.argv[3]!)
const limitBytes = memory('max')
assert(limitBytes > 0 && limitBytes <= 1024 ** 3)
assert.equal(memory('swap.max'), 0)
const root = mkdtempSync(join(tmpdir(), 'farm-memory-'))
function snapshot(name: string, start: number) {
  const events = readFileSync('/sys/fs/cgroup/memory.events', 'utf8')
  const max = /^max (\d+)$/m.exec(events)
  assert(max, 'Missing cgroup memory.max event counter')
  assert.match(events, /^oom 0$/m)
  assert.match(events, /^oom_kill 0$/m)
  return {
    name, elapsedMs: Math.round(performance.now() - start), cumulativePeakBytes: memory('peak'),
    cumulativeMaxEvents: Number(max[1]),
  }
}
const stages: ReturnType<typeof snapshot>[] = []
function run(name: string, ...args: string[]) {
  const start = performance.now()
  const child = spawnSync(command, [name, ...args], { cwd: root, timeout: 120000, encoding: 'utf8' })
  if (child.status !== 0) {
    console.error(JSON.stringify({ kind: 'synthetic-farm-memory-failure-v1', name, limitBytes,
      stages, signal: child.signal, exitCode: child.status, peakBytes: memory('peak'),
      memoryEvents: readFileSync('/sys/fs/cgroup/memory.events', 'utf8').trim() }))
  }
  if (child.error) throw child.error
  assert.equal(child.status, 0, child.signal ?? child.stderr)
  assert.equal(child.stderr, '')
  stages.push(snapshot(name, start))
  return JSON.parse(child.stdout)
}

try {
  const bench = run('farming:bench', examples, 'bench')
  assert(bench.synthetic && bench.standalone && bench.hardwareVerified === false && bench.waterEmitted === 0)
  const start = performance.now()
  const pngBytes = generateSurvey(root, examples)
  stages.push(snapshot('synthetic-photos', start))
  const maps = run('mapping:register', 'route.json', 'campaign.json', 'maps')
  checkRegistration(maps)
  const review = run('farming:scout', 'maps', maps.manifestSha256, '1796172801000', 'scout')
  const report = JSON.parse(readFileSync(join(root, 'scout/report.json'), 'utf8'))
  checkSurvey(maps, review, report)
  for (const [file, hash] of Object.entries(surveyFiles))
    assert.equal(createHash('sha256').update(readFileSync(join(root, file))).digest('hex'), hash)
  const final = snapshot('complete', start)
  console.log(JSON.stringify({ kind: 'synthetic-farm-memory-v1', limitBytes, swapLimitBytes: 0, peakBytes: final.cumulativePeakBytes, maxEvents: final.cumulativeMaxEvents,
    stages, pngBytes, width, height, frames: 3, binarySha256: bench.executableSha256, mapSha256: maps.manifestSha256,
    surveySha256: review.surveySha256, hardwareVerified: false, cameraOpened: false }))
}
finally { rmSync(root, { recursive: true, force: true }) }
