import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

// Run in a new isolated cgroup. The peak covers this generator, CLI children
// and charged file cache. It is not a measurement of a Pi, OS or CSI buffers.
const sha = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')
const width = 4056, height = 3040
function chunk(kind: string, data: Buffer) {
  const buffer = Buffer.alloc(data.length + 12)
  buffer.writeUInt32BE(data.length)
  buffer.write(kind, 4)
  data.copy(buffer, 8)
  buffer.writeUInt32BE(crc32(buffer.subarray(4, -4)), buffer.length - 4)
  return buffer
}

function photo(visit: number) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  const rows = Buffer.alloc(height * (width * 3 + 1))
  let seed = 42 + visit
  for (let y = 0; y < height; y++) {
    let index = y * (width * 3 + 1) + 1
    for (let x = 0; x < width; x++) {
      // Independent rectangular loss grows from four to eight square metres.
      const bare = y >= 1220 && y < 1820 && x >= 1428 && x < 1428 + visit * 600
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      rows[index++] = bare ? 170 : 47
      rows[index++] = (bare ? 80 : 145) + (seed >>> 27)
      rows[index++] = 55
    }
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 1 })), chunk('IEND', Buffer.alloc(0))])
}

function survey(root: string, examples: string) {
  const route = JSON.parse(readFileSync(join(examples, 'pests/route.json'), 'utf8'))
  assert.equal(route.source, 'synthetic')
  const plan = JSON.stringify({ ...route, samplesPerSide: 64, repeatChecks: { minLocations: 3, maxShiftMm: 20 } })
  writeFileSync(join(root, 'route.json'), plan)
  function point(x: number, y: number) {
    return { id: 'p-' + x + '-' + y, eastMm: 500000000 + x * 1000, northMm: 4100000000 - y * 1000,
      x: 228 + x * 300, y: 320 + y * 300, boundMm: 2 }
  }
  const registration = { control: [point(0, 0), point(12, 0), point(12, 8), point(0, 8)],
    checks: [point(2, 2), point(10, 2), point(6, 6)] }
  let pngBytes = 0
  const visits = [0, 1, 2].map(sequence => {
    const bytes = photo(sequence)
    pngBytes += bytes.length
    const image = { captureId: 'frame-' + sequence, triggerId: 'event-' + sequence, capturedAtMs: 1796000000000 + sequence * 86400000 }
    writeFileSync(join(root, image.captureId + '.png'), bytes)
    return { sequence, visitId: 'visit-' + sequence, triggers: [{ ...image, imageSha256: sha(bytes) }], images: [{ ...image, registration }] }
  })
  writeFileSync(join(root, 'campaign.json'), JSON.stringify({ profile: 'plane-registration-v1', routeSha256: sha(plan),
    geometry: 'declared-flat-undistorted', independence: 'declared-held-out', calibrationId: 'synthetic', toleranceMm: 20, maxVisitSpanMs: 0, visits }))
  return pngBytes
}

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
  const pngBytes = survey(root, examples)
  stages.push(snapshot('synthetic-photos', start))
  const maps = run('mapping:register', 'route.json', 'campaign.json', 'maps')
  // Keep the pre-optimization ARM64 evidence fixed, including the full
  // registered artifact inventory and the resulting scouting survey.
  assert.equal(maps.manifestSha256, '4f3f03ef3db694e6cce24118937e4d42bbc179c66e4e70ab6e7635c048dce5bc')
  assert.equal(maps.unknownPixels, 0)
  assert.equal(maps.checkpoints.repeatedLocations, 3)
  const review = run('farming:scout', 'maps', maps.manifestSha256, '1796172801000', 'scout')
  assert.equal(review.surveySha256, 'c35972142f45bed4047d1a56b166800ad323ef0a65753a4ce17a34a755f34fa0')
  assert.equal(review.alignment.passed, true)
  assert.equal(review.currentAlerts, 1)
  assert.equal(review.unknownCells, 0)
  const report = JSON.parse(readFileSync(join(root, 'scout/report.json'), 'utf8'))
  assert.deepEqual(report.timeline.map((visit: { patches: { cells: number[] }[] }) => visit.patches.map(p => p.cells)), [
    [[40, 41, 52, 53]], [[40, 41, 42, 43, 52, 53, 54, 55]],
  ])
  const final = snapshot('complete', start)
  console.log(JSON.stringify({ kind: 'synthetic-farm-memory-v1', limitBytes, swapLimitBytes: 0, peakBytes: final.cumulativePeakBytes, maxEvents: final.cumulativeMaxEvents,
    stages, pngBytes, width, height, frames: 3, binarySha256: bench.executableSha256, mapSha256: maps.manifestSha256,
    surveySha256: review.surveySha256, hardwareVerified: false, cameraOpened: false }))
}
finally { rmSync(root, { recursive: true, force: true }) }
