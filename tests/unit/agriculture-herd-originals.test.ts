import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createImageData, encode } from 'ts-images'
import { herdDigest } from '../../resources/functions/drone/agriculture/herd'
import { jpegFrame } from '../../resources/functions/drone/agriculture/herd-jpeg'
import { assessHerdTrial, readHerdCriteria } from '../../resources/functions/drone/agriculture/herd-trial'
import { reviewHerdOriginals, reviewHerdSplit, scoreHerdBoxes } from '../../resources/functions/drone/agriculture/herd-boxes'

async function fixture(duplicate = false) {
  const root = mkdtempSync(join(tmpdir(), 'herd-originals-'))
  const folder = join(root, 'originals')
  mkdirSync(folder)
  const example = (file: string) => readFileSync('examples/herd/' + file, 'utf8')
  writeFileSync(join(folder, 'protocol.txt'), example('split-protocol.txt'))
  let inventory = example('split.csv').replace('split-v1', 'split-v2')
  let predictions = example('predictions.csv'), labels = example('labels.csv')
  const names = []
  for (const [i, key] of ['3', '4', 'a', 'b'].entries()) {
    const image = createImageData(100, 100, { hasAlpha: false, bitDepth: 8 })
    image.data.fill(40 + (duplicate && i === 2 ? 0 : i * 50))
    const jpg = await encode(image, 'jpeg')
    // A JPEG comment changes the original digest but leaves the primary pixels intact.
    const bytes = duplicate && i === 2
      ? Buffer.concat([jpg.subarray(0, 2), Buffer.from([255, 254, 0, 4, 65, 66]), jpg.subarray(2)]) : jpg
    const sha = herdDigest(bytes)
    const name = join(folder, sha + '.jpg')
    writeFileSync(name, bytes)
    names.push(name)
    inventory = inventory.replace(key.repeat(64), sha)
    predictions = predictions.replace(key.repeat(64), sha)
    labels = labels.replace(key.repeat(64), sha)
  }
  const save = (file: string, text: string) => {
    const path = join(root, file)
    writeFileSync(path, text)
    return path
  }
  const path = save('inventory.csv', inventory)
  const run = (...args: string[]) => spawnSync(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', 'farming:herd-split', path, ...args],
    { encoding: 'utf8', timeout: 30000 })
  return { run, root, folder, names, inventory, predictions, labels, save, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('a metadata-only copy crossing groups stops scoring before either return is read', async () => {
  const f = await fixture(true)
  try {
    const audit = await reviewHerdOriginals(f.inventory, f.folder)
    expect(audit.report).toMatchObject({ concerns: ['repeated-pixels'], decodedFrames: 4, repeatedPixelFrames: 1 })
    expect(() => audit.bindPredictions(herdDigest(f.inventory), f.predictions, audit.report.pixelsSha256)).toThrow()
    const result = f.run('--evidence', f.folder, '--inventory-sha256', herdDigest(f.inventory), '--pixels-sha256', audit.report.pixelsSha256,
      '--predictions', 'missing.csv', '--predictions-sha256', '0'.repeat(64), '--labels', 'missing.csv')
    expect(result.status).toBe(2)
    expect(JSON.parse(result.stdout)).toEqual(audit.report)
  }
  finally { f.cleanup() }
}, 40000)

test('v2 checks the exact inventory, protocol, dimensions and JPEG bytes including training inputs', async () => {
  const f = await fixture()
  try {
    expect(() => reviewHerdSplit(f.inventory)).toThrow()
    const check = (csv = f.inventory) => reviewHerdOriginals(csv, f.folder)
    await expect(check(f.inventory.replace('split-v2', 'split-v1'))).rejects.toThrow()
    await expect(check(f.inventory.replace('100,100', '100,101'))).rejects.toThrow()
    const extra = join(f.folder, 'extra.jpg')
    writeFileSync(extra, 'extra')
    await expect(check()).rejects.toThrow()
    unlinkSync(extra)
    const train = f.names[0]!
    const original = readFileSync(train)
    const start = original.indexOf(Buffer.from([255, 218])) + 2
    const broken = Buffer.concat([original.subarray(0, start + original.readUInt16BE(start)), Buffer.from([255, 217])])
    expect(jpegFrame(broken)).toEqual({ width: 100, height: 100 })
    const brokenPath = join(f.folder, herdDigest(broken) + '.jpg')
    unlinkSync(train)
    writeFileSync(brokenPath, broken)
    await expect(check(f.inventory.replace(herdDigest(original), herdDigest(broken)))).rejects.toThrow()
    unlinkSync(brokenPath)
    writeFileSync(train, readFileSync(f.names[1]!))
    await expect(check()).rejects.toThrow()
    unlinkSync(train)
    const target = join(f.root, 'target.jpg')
    writeFileSync(target, original)
    symlinkSync(target, train)
    await expect(check()).rejects.toThrow()
    unlinkSync(train)
    writeFileSync(train, original)
    writeFileSync(join(f.folder, 'protocol.txt'), 'changed')
    await expect(check()).rejects.toThrow()
  }
  finally { f.cleanup() }
})

test('v2 retains pixel evidence through prediction freeze and final comparison and refuses downgrade', async () => {
  const f = await fixture()
  try {
    const inputs = ['--evidence', f.folder]
    const initial = f.run(...inputs)
    expect(initial.status).toBe(0)
    const report = JSON.parse(initial.stdout)
    expect(report).toMatchObject({ decodedFrames: 4, repeatedPixelFrames: 0, concerns: [], fieldAcceptanceVerified: false })
    expect(initial.stdout).not.toContain(f.root)
    const bind = [...inputs, '--inventory-sha256', report.inventorySha256, '--predictions', f.save('predictions.csv', f.predictions)]
    const pixels = ['--pixels-sha256', report.pixelsSha256]
    for (const args of [[], bind, [...bind, '--pixels-sha256', '1'.repeat(64)], [...inputs, ...pixels]]) {
      const failed = f.run(...args)
      expect(failed.status).toBe(1)
      expect(failed.stdout).toBe('')
    }
    const frozen = f.run(...bind, ...pixels)
    expect(frozen.status).toBe(0)
    expect(JSON.parse(frozen.stdout).pixelsSha256).toBe(report.pixelsSha256)
    const score = f.run(...bind, ...pixels, '--predictions-sha256', JSON.parse(frozen.stdout).predictionsSha256, '--labels', f.save('labels.csv', f.labels))
    expect(score.status).toBe(0)
    expect(JSON.parse(score.stdout)).toMatchObject({ pixelsSha256: report.pixelsSha256, comparison: { total: { labels: 2, predictions: 3 } } })
  }
  finally { f.cleanup() }
}, 250000)

function protocol(predictions: string, limits = '2,1,0,0,1000000') {
  const method = predictions.split('\n')[0]!.split(',').slice(3).join(',')
  return 'cattle-trial-v1,' + method + ',' + limits + '\nPrivate grower notes\n'
}

test('v3 checks the frozen method before labels and withholds a pooled success when farms lack controls', async () => {
  const f = await fixture()
  try {
    const text = protocol(f.predictions)
    const csv = f.inventory.replace('split-v2', 'split-v3').replace(f.inventory.split('\n')[0]!.split(',')[3]!, herdDigest(text))
    f.save('inventory.csv', csv)
    f.save('originals/protocol.txt', text)
    const initial = f.run('--evidence', f.folder)
    expect(initial.status).toBe(0)
    expect(initial.stdout).not.toContain('Private grower')
    const report = JSON.parse(initial.stdout)
    expect(report).toMatchObject({ profile: 'cattle-split-review-v3', criteria: { minLabels: 2, minZeroLabelFrames: 1 } })
    const bind = ['--evidence', f.folder, '--inventory-sha256', report.inventorySha256, '--pixels-sha256', report.pixelsSha256,
      '--predictions', f.save('predictions.csv', f.predictions)]
    const frozen = f.run(...bind)
    expect(frozen.status).toBe(0)
    expect(JSON.parse(frozen.stdout).comparison).toBeUndefined()
    const score = f.run(...bind, '--predictions-sha256', JSON.parse(frozen.stdout).predictionsSha256, '--labels', f.save('labels.csv', f.labels))
    expect(score.status).toBe(2)
    expect(JSON.parse(score.stdout).trial).toEqual({
      withinLimits: false, fieldAcceptanceVerified: false, farms: [
        { farm: 'north', concerns: ['too-few-zero-label-frames'], centreMissRate: 0, iou50MissRate: 0, suggestionsPerZeroLabelFrame: null },
        { farm: 'south', concerns: ['too-few-labels'], centreMissRate: null, iou50MissRate: null, suggestionsPerZeroLabelFrame: 1 },
      ],
    })
    const audit = await reviewHerdOriginals(csv, f.folder)
    for (const field of ['c'.repeat(64), 'd'.repeat(64), 'e'.repeat(64), '100000\n']) {
      const changed = f.predictions.replace(field, field.startsWith('1') ? '100001\n' : 'f'.repeat(64))
      expect(() => audit.bindPredictions(report.inventorySha256, changed, report.pixelsSha256)).toThrow()
    }
    f.save('predictions.csv', f.predictions.replace('100000\n', '100001\n'))
    expect(f.run(...bind).status).toBe(1)
    f.save('originals/protocol.txt', text + 'changed')
    await expect(reviewHerdOriginals(csv, f.folder)).rejects.toThrow()
  }
  finally { f.cleanup() }
}, 180000)

test('trial limits include equality, protect zero-label denominators and distinguish box and centre misses', () => {
  const read = (name: string) => readFileSync('examples/herd/' + name + '.csv', 'utf8').replace('south', 'north')
  const labels = read('labels'), predictions = read('predictions')
  const criteria = (limits?: string) => readHerdCriteria(Buffer.from(protocol(predictions, limits)))
  const changed = predictions.replace('0,0,10000,10000', '0,0,9999,10000')
  const run = scoreHerdBoxes(labels, changed)
  expect(assessHerdTrial(criteria('2,1,0,500000,1000000'), run).withinLimits).toBe(true)
  expect(assessHerdTrial(criteria('2,1,0,499999,999999'), run).farms[0]!.concerns)
    .toEqual(['iou50-misses', 'suggestions-on-zero-label-frames'])
  const missed = scoreHerdBoxes(labels, predictions.replace('0,0,10000,10000', '50000,0,60000,10000'))
  expect(assessHerdTrial(criteria(), missed).farms[0]!.concerns).toEqual(['centre-misses', 'iou50-misses'])
  for (const bad of ['2,0,0,0,0', '0,1,0,0,0', '129,255,0,0,0', '2,1,0,1000001,0', '2,1,0,0,128000001', '2,1,0,0,1.2', '2,1,0,0,0,0'])
    expect(() => criteria(bad)).toThrow()
})
