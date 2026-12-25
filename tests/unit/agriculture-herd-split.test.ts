import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { readFileSync } from 'node:fs'
import { herdDigest } from '../../resources/functions/drone/agriculture/herd'
import { reviewHerdSplit, scoreHerdBoxes } from '../../resources/functions/drone/agriculture/herd-boxes'

const path = 'examples/herd/'
const inventory = readFileSync(path + 'split.csv', 'utf8')
const predictions = readFileSync(path + 'predictions.csv', 'utf8')
const labels = readFileSync(path + 'labels.csv', 'utf8')
const sha = herdDigest(inventory)

test('a split receipt binds exact bytes, a protocol and complete test membership independent of order', () => {
  const split = reviewHerdSplit(inventory)
  expect(split.report).toMatchObject({
    inventorySha256: sha, protocolSha256: herdDigest(readFileSync(path + 'split-protocol.txt')),
    namedFarms: 4, namedFlights: 4, counts: { train: 1, tune: 1, test: 2 },
    trainingHistoryVerified: false, fieldAcceptanceVerified: false, concerns: [],
  })
  const bound = split.bindPredictions(sha, predictions)
  expect(bound.predictionsSha256).toBe(herdDigest(predictions))
  expect(bound.method).toEqual(scoreHerdBoxes(labels, predictions).method)
  expect(JSON.stringify(bound)).not.toContain('north')
  const empty = predictions.replace('100,100,1\n100,200,900,1000', '100,100,0')
  expect(split.bindPredictions(sha, empty).predictionsSha256).toBe(herdDigest(empty))
  expect(() => reviewHerdSplit(inventory.replaceAll('\n', '\r\n')).bindPredictions(sha, predictions)).toThrow()
  const incomplete = predictions.trim().split('\n')
  incomplete.splice(1, 2)
  for (const bad of [incomplete.join('\n').replace('synthetic,2', 'synthetic,1'),
    predictions.replace('north', 'other'), predictions.replace('f1,', 'f8,'),
    predictions.replace('100,100,2', '101,100,2'), predictions.replace('synthetic', 'field'),
    predictions.replace('a'.repeat(64), '3'.repeat(64))])
    expect(() => split.bindPredictions(sha, bad)).toThrow()
})

test('reject undisclosed origins, a reused farm, a flight crossing roles and a renamed duplicate image', () => {
  for (const [from, to, concern] of [
    ['west', 'north', 'farm-in-multiple-groups'], ['f3', 'f1', 'conflicting-flight'],
    ['west', 'unknown', 'unresolved-origin'], ['f4', 'unknown', 'unresolved-origin'],
    ['3'.repeat(64), 'b'.repeat(64), 'repeated-photo'],
  ] as const) {
    const changed = inventory.replace(from, to)
    const split = reviewHerdSplit(changed)
    expect(split.report.concerns).toContain(concern)
    expect(() => split.bindPredictions(herdDigest(changed), predictions)).toThrow()
  }
  for (const bad of [inventory + '\n', inventory.replace('train,', 'test,'), inventory.replace('synthetic,4', 'synthetic,3'),
    inventory.replace('tune,', 'random,'), inventory.replace('100,100', '100,16385'), inventory.replace('north', '../north')])
    expect(() => reviewHerdSplit(bad)).toThrow()
})

test('standalone entrypoint requires both prior digests before returning any score', () => {
  const run = (...args: string[]) => spawnSync(process.execPath,
    ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', 'farming:herd-split', path + 'split.csv', ...args], { encoding: 'utf8', timeout: 30000 })
  const bind = ['--inventory-sha256', sha, '--predictions', path + 'predictions.csv']
  const seal = ['--predictions-sha256', herdDigest(predictions), '--labels', path + 'labels.csv']
  for (const args of [seal, bind.slice(2), [...bind, ...seal.slice(2)], [...bind, ...seal.map(x => x === herdDigest(predictions) ? sha : x)]]) {
    const result = run(...args)
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
  }
  const frozen = run(...bind)
  expect(frozen.status).toBe(0)
  expect(JSON.parse(frozen.stdout).comparison).toBeUndefined()
  const final = run(...bind, ...seal)
  expect(final.status).toBe(0)
  expect(JSON.parse(final.stdout).comparison).toEqual(scoreHerdBoxes(labels, predictions))
}, 190000)
