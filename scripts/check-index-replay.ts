import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const replayFiles = ['input.json', 'change.tif', 'preview.png', 'baseline.json', 'blocks.svg', 'blocks.geojson', 'manifest.json']

export function indexReplayArgs(examples: string, destination: string) {
  const base = join(examples, 'index-map')
  return ['agriculture:index', join(base, 'later/input.json'), destination,
    '--baseline', join(base, 'earlier/input.json'), '--blocks', '2']
}

// Trust neither CLI stdout nor a manifest alone. Hash each installed output.
export function checkIndexReplay(directory: string, report: unknown) {
  const digests = replayFiles.map(name => createHash('sha256').update(readFileSync(join(directory, name))).digest('hex'))
  const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'))
  assert.deepEqual(report, { ...manifest, manifestSha256: digests.at(-1) })
  assert.deepEqual(manifest.files.map((entry: { path: string, sha256: string }) => [entry.path, entry.sha256]),
    replayFiles.slice(0, -1).map((path, i) => [path, digests[i]]))
  assert.equal(manifest.profile, 'external-ndvi-change-v1')
  assert.equal(manifest.source, 'synthetic')
  assert.deepEqual([manifest.baselineVisit, manifest.visit], ['earlier', 'later'])
  assert.deepEqual([manifest.observed, manifest.baselineOnly, manifest.currentOnly, manifest.neither], [4, 2, 1, 1])
  assert.deepEqual([manifest.baselineMean, manifest.currentMean, manifest.mean, manifest.observedM2], [0.5, 0.25, -0.25, 1.5])
  assert.equal(manifest.agronomicInference, false)
  const blocks = JSON.parse(readFileSync(join(directory, 'blocks.geojson'), 'utf8'))
  assert.deepEqual(blocks.features.map((item: { properties: { mean: number | null } }) => item.properties.mean), [-0.25, null])
  return digests
}
