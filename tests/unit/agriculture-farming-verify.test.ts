import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const request = resolve('examples/farming-collection.json')
const refusal = 'Farming collection verification unavailable: invalid retained evidence or output failure\n'
const hash = (content: Uint8Array) => createHash('sha256').update(content).digest('hex')

function run(args: string[], expected: 0 | 1 | 2, entry: 'source' | 'buddy' = 'source') {
  const command = entry === 'buddy' ? './buddy' : process.execPath
  const argv = entry === 'buddy' ? args : ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', ...args]
  const path = process.execPath.slice(0, process.execPath.lastIndexOf('/')) + ':' + (process.env.PATH ?? '')
  const start = performance.now()
  const result = spawnSync(command, argv, {
    env: { ...process.env, PATH: path }, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 30000,
  })
  // Retain process evidence without including paths, digests or captured farm data.
  const observation = JSON.stringify({
    entry, operation: args[0], pid: result.pid, elapsedMs: Math.round(performance.now() - start),
    status: result.status, signal: result.signal, errorCode: (result.error as NodeJS.ErrnoException | undefined)?.code ?? null,
    stdoutBytes: Buffer.byteLength(result.stdout ?? ''), stderrBytes: Buffer.byteLength(result.stderr ?? ''),
  })
  expect(result.status, observation).toBe(expected)
  expect(result.signal, observation).toBeNull()
  expect(result.error, observation).toBeUndefined()
  return result
}

test('the farming verifier joins retained bytes to a recomputed layer and refuses damaged or incomplete evidence', () => {
  const parent = mkdtempSync(join(tmpdir(), 'drone-farming-verify-'))
  try {
    const root = join(parent, 'collected')
    const collected = run(['farming:collect', request, root], 0)
    expect(collected.stderr).toBe('')
    const delivery = JSON.parse(collected.stdout)
    const digest = delivery.attempt.manifestSha256
    const command = ['farming:verify', root, digest]
    const before = Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true })
      .filter(file => file.isFile())
      .map(file => [join(file.parentPath, file.name), hash(readFileSync(join(file.parentPath, file.name)))]))
    const verified = run(command, 0, 'buddy')
    expect(verified.stderr).toBe('')
    expect(verified.stdout.split('\n')).toHaveLength(2)
    const evidence = JSON.parse(verified.stdout)
    expect(evidence.kind).toBe('farming-synthetic-collection-verification')
    expect(evidence.attempt).toEqual(delivery.attempt)
    expect(evidence.record).toEqual(delivery.record)
    expect(evidence.record.layer.cells).toHaveLength(256)
    expect(evidence.record.synthetic).toBe(true)
    expect(evidence.record.physicalFlightEnabled).toBe(false)
    expect(evidence.record.operationalMissionCompleted).toBe(false)
    expect(evidence.record.layer.observedAreaM2).toBeGreaterThan(0)
    expect(evidence.producerAuthenticated).toBe(false)
    expect(evidence.verifiedDatasetFiles).toBe(Object.keys(before).filter(path => path.startsWith(join(root, 'dataset'))).length - 1)
    expect(run(command, 0).stdout).toBe(verified.stdout)
    const compact = run([...command, '--summary'], 0)
    expect(compact.stderr).toBe('')
    expect(Buffer.byteLength(compact.stdout)).toBeLessThan(16384)
    expect(JSON.parse(compact.stdout)).toEqual({
      ...evidence,
      kind: 'farming-synthetic-collection-verification-summary',
      record: {
        ...evidence.record,
        layer: { fieldAreaM2: evidence.record.layer.fieldAreaM2, observedAreaM2: evidence.record.layer.observedAreaM2 },
      },
    })
    for (const [path, identity] of Object.entries(before))
      expect(hash(readFileSync(path))).toBe(identity)

    const verifyRefusal = (args = command) => {
      const result = run(args, 1)
      expect(result.stderr).toBe(refusal)
      expect(result.stdout).toBe('')
    }
    verifyRefusal(['farming:verify', root, '0'.repeat(64)])
    const bandDirectory = join(root, 'dataset/bands')
    const plane = join(bandDirectory, readdirSync(bandDirectory).find(name => name.endsWith('.uint16le'))!)
    const original = readFileSync(plane)
    const damaged = Buffer.from(original)
    damaged[0] = damaged[0]! ^ 0xff
    writeFileSync(plane, damaged)
    verifyRefusal()
    writeFileSync(plane, original)

    const marker = join(root, 'dataset/manifest.json')
    const savedMarker = join(parent, 'dataset-manifest.json')
    renameSync(marker, savedMarker)
    verifyRefusal()
    renameSync(savedMarker, marker)
    const savedBands = join(parent, 'bands')
    renameSync(bandDirectory, savedBands)
    symlinkSync(savedBands, bandDirectory)
    verifyRefusal()
    unlinkSync(bandDirectory)
    renameSync(savedBands, bandDirectory)

    const resultPath = join(root, 'attempt/result.json')
    const attemptPath = join(root, 'attempt/manifest.json')
    const forgedResult = Buffer.from(JSON.stringify({
      ...delivery.record, layer: { ...delivery.record.layer, observedAreaM2: 0 },
    }) + '\n')
    writeFileSync(resultPath, forgedResult)
    const attempt = JSON.parse(readFileSync(attemptPath, 'utf8'))
    Object.assign(attempt.files.find((file: { path: string }) => file.path === 'result.json'), { byteLength: forgedResult.length, sha256: hash(forgedResult) })
    const forgedMarker = Buffer.from(JSON.stringify(attempt, null, 2) + '\n')
    writeFileSync(attemptPath, forgedMarker)
    verifyRefusal(['farming:verify', root, hash(forgedMarker)])
  }
  finally { rmSync(parent, { recursive: true, force: true }) }
}, 120000)

test('an intact incomplete survey verifies as incomplete and keeps its uncovered cells', () => {
  const parent = mkdtempSync(join(tmpdir(), 'drone-farming-incomplete-'))
  try {
    const root = join(parent, 'incomplete')
    const input = join(parent, 'short.json')
    const declaration = JSON.parse(readFileSync(request, 'utf8'))
    declaration.simulation.seconds = 8
    writeFileSync(input, JSON.stringify(declaration))
    const collected = run(['farming:collect', input, root], 2)
    const delivery = JSON.parse(collected.stdout)
    const verified = run(['farming:verify', root, delivery.attempt.manifestSha256], 2)
    expect(verified.stderr).toBe('')
    const evidence = JSON.parse(verified.stdout)
    expect(evidence.record.outcome.status).toBe('incomplete')
    expect(evidence.record.layer.observedAreaM2).toBe(0)
    expect(evidence.record.layer.cells.every((cell: { ndvi: number | null }) => cell.ndvi === null)).toBe(true)
  }
  finally { rmSync(parent, { recursive: true, force: true }) }
}, 120000)
