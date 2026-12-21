import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createImageData, encode } from 'ts-images'
import { herdDigest } from '../../resources/functions/drone/agriculture/herd'
import { jpegFrame } from '../../resources/functions/drone/agriculture/herd-jpeg'
import { reviewHerdOriginals, reviewHerdSplit } from '../../resources/functions/drone/agriculture/herd-boxes'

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
  const run = (...args: string[]) => spawnSync(process.execPath, ['--no-install', 'bin/drone.ts', 'farming:herd-split', path, ...args],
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
