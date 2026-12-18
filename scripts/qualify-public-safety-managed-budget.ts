import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { inflateSync } from 'node:zlib'
import { surveyCaptureLimit } from '../resources/functions/drone/mapping/capture-limits'
import { publicSafetyEvidenceLimits, replayPublicSafetyRecording } from '../resources/functions/drone/public-safety/evidence'
import { simulatePublicSafety } from '../resources/functions/drone/public-safety/runtime'
import { renderPublicSafetyDataset } from '../resources/functions/drone/public-safety/export'
// Explicit qualification for the documented pinned profile, not a flight or power-loss test.
// A version/source change requires reviewing the derivation before updating these assertions.
const project = resolve(import.meta.dir, '..')
const hash = (path: string) => createHash('sha256').update(readFileSync(resolve(project, path))).digest('hex')
assert.equal(Bun.version, '1.4.4', 'Requalify the Bun compression implementation')
assert.equal(Bun.revision, '38afee6c84fcf48c0edb2466aa4b27d287a59c30', 'Requalify the Bun source revision')
assert(['arm64', 'x64'].includes(process.arch), 'Requalify the compression architecture')
assert.equal(process.versions.zlib, '12731092979c6d07f42da27da673a9f6c7b13586', 'Requalify the zlib implementation')
assert.equal(JSON.parse(readFileSync(resolve(project, 'node_modules/ts-images/package.json'), 'utf8')).version, '0.2.40')
assert.equal(JSON.parse(readFileSync(resolve(project, 'node_modules/@stacksjs/ts-png/package.json'), 'utf8')).version, '0.1.11')
assert.equal(Bun.resolveSync('@stacksjs/ts-png', resolve(project, 'node_modules/ts-images/dist')), resolve(project, 'node_modules/@stacksjs/ts-png/dist/index.js'))
const qualifiedSources = {
  'node_modules/ts-images/dist/src/index.js': 'c8bf0a3b73526213347e5c1d6428c1175f677a0b3e0f8df4961d183a5a2331d3',
  'node_modules/ts-images/dist/chunk-n4qeg0v6.js': '2d2bcd087a8179345b9918e3e5db5da42d0b0f54f857fedbae624dea439bdd32',
  'node_modules/ts-images/dist/chunk-927azahd.js': 'ca85fd5321bcdcf22c691ba8c1c9cc9871e851cbe46e34097b2f7781581e0627',
  'node_modules/@stacksjs/ts-png/dist/index.js': '098e5404d7aeaec5596696195c5ef9c3a29cb8ba4a55fc3207f80773ec7b0407',
  'resources/functions/drone/public-safety/export.ts': '89f9bca35bf92c55cd34325fdacd439b5739c8e3f20c983b028a678fa7fc0a45',
  'resources/functions/drone/public-safety/evidence.ts': 'ace645925e3ac87e400470a7c6bad064d5b7f03f1961eae844c6373c13b1de54',
  'resources/functions/drone/public-safety/camera.ts': 'b38f628adf9ab036ffd1cba7c87789f0284949d2e7c0c88d3be6f8f2577189e7',
  'resources/functions/drone/public-safety/planner.ts': '7fd13821ba4578471d6956b08c63a0bc2065772fdb0b830db48495bd432b4fad',
  'resources/functions/drone/public-safety/runtime.ts': 'c3fe04c044cfcc7243df5a086d4b8efb42f7ffb8794e52c193aeeb75d0d15f7c',
  'resources/functions/drone/mapping/runtime.ts': '3a2142dd992a7f9d4bc921b3df724e33e4d3242508b343334a4e7a06eb543f4c',
  'resources/functions/drone/mapping/capture-limits.ts': 'e8c7e7b380136fbd3da5228d87ce4f6240dc0340129cce32d3cff485943ee26a',
  'resources/functions/drone/mapping/camera.ts': '0e03bc0fdbc4c540e7c915d0d2fb830f3bc1a201bb758aaa19dbc8f5807725e6',
  'resources/functions/drone/mapping/exposure.ts': '5052213f8464f45ef2690af7b34d7dc7dd2f1223a08d3c6dfb1b79b4b0723c5b',
  'resources/functions/drone/mapping/mission-budget.ts': 'e7b659bd115832ae055520e56e14b6a1d882ebe222e999545548ff90eeefea13',
} as const
for (const [path, expected] of Object.entries(qualifiedSources)) assert.equal(hash(path), expected, `Requalify changed source: ${path}`)
const text = 'a'.repeat(256)
assert.equal(surveyCaptureLimit, 256, 'Requalify capture count, ID width and managed derivative budget')
const count = surveyCaptureLimit
const fileCount = 3 * count + 2
const maximum = Number.MAX_SAFE_INTEGER
const upperManifest = {
  version: 1,
  evidence: text,
  replayProfile: text,
  incidentId: text,
  revision: text,
  visitId: text,
  purpose: text,
  retention: { policyId: text, expiresAt: text, hold: text },
  physicalFlightEnabled: false,
  physicalThermalVerified: false,
  identityAuthenticated: false,
  retentionDeletionEnforced: false,
  custody: text,
  status: text,
  faultDemonstrated: false,
  images: Array.from({ length: count }, () => ({
    captureId: text, visible: text, thermal: text, support: text, width: maximum, height: maximum,
  })),
  files: Array.from({ length: fileCount }, () => ({ path: text, bytes: maximum, sha256: 'a'.repeat(64) })),
  persistence: text,
  hardwarePowerLossTested: false,
}
let readmeBytes = 0
const models = ['scaled', 'direct'] as const
for (const model of models) {
  const run = simulatePublicSafety({ seconds: 10 }, model)
  const data = await renderPublicSafetyDataset(run)
  assert.equal(run.survey.version, 1)
  assert(!Object.hasOwn(run.survey, 'readoutUs'))
  assert(run.survey.captures.every(frame => !Object.hasOwn(frame, 'readoutUs')))
  assert(run.survey.captures.length <= count)
  assert.equal(run.captures.length, run.survey.captures.length)
  assert.equal(data.files.length, 3 * run.captures.length + 2)
  for (const [index, frame] of run.survey.captures.entries()) {
    assert.equal(frame.id, `photo-${String(index + 1).padStart(4, '0')}`)
    const file = data.files.find(item => item.path === `images/${frame.id}.png`)
    assert(file && typeof file.contents !== 'string')
    const encoded = Buffer.from(file.contents)
    assert.equal(encoded.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    assert.equal(encoded.readUInt32BE(8), 13)
    assert.equal(encoded.toString('ascii', 12, 16), 'IHDR')
    assert.equal(encoded.readUInt32BE(16), frame.width)
    assert.equal(encoded.readUInt32BE(20), frame.height)
    assert.deepEqual([...encoded.subarray(24, 29)], [8, 6, 0, 0, 0])
    const compressedBytes = encoded.readUInt32BE(33)
    assert.equal(encoded.toString('ascii', 37, 41), 'IDAT')
    assert.equal(encoded.length, compressedBytes + 57)
    assert.equal(encoded.subarray(-12).toString('hex'), '0000000049454e44ae426082')
    const bytes = frame.height * (1 + 4 * frame.width)
    assert.equal(inflateSync(encoded.subarray(41, 41 + compressedBytes), { maxOutputLength: bytes }).length, bytes)
  }
  const { canonical } = replayPublicSafetyRecording(run)
  assert.equal(Buffer.byteLength(canonical) <= publicSafetyEvidenceLimits.recordingBytes, true)
  assert(data.files.find(file => file.path === 'recording.json')?.contents === canonical + '\n', 'Managed recording must contain exactly the replay-matched canonical bytes and one LF')
  readmeBytes = Math.max(readmeBytes, Buffer.byteLength(data.files.find(file => file.path === 'README.txt')!.contents))
  assert(readmeBytes <= 4096)
  const actual = JSON.parse(data.manifestJson)
  assert.deepEqual(Object.keys(actual), Object.keys(upperManifest))
  assert.deepEqual(Object.keys(actual.retention).sort(), Object.keys(upperManifest.retention).sort())
  assert(actual.images.length > 0 && actual.files.length > 0)
  assert.deepEqual(Object.keys(actual.images[0]), Object.keys(upperManifest.images[0]!))
  assert.deepEqual(Object.keys(actual.files[0]), Object.keys(upperManifest.files[0]!))
}
const upperManifestBytes = Buffer.byteLength(JSON.stringify(upperManifest, null, 2)) + 1
assert(upperManifestBytes <= 1024 * 1024)

const source = publicSafetyEvidenceLimits.recordingBytes
const pixels = Math.floor(source / 14)
const filtered = 4 * pixels + Math.ceil(pixels / 16)
const compressed = filtered + Math.ceil(filtered / 8) + Math.ceil(filtered / 64) + 13 * count
const png = compressed + 57 * count
const derivatives = png + 3 * pixels
const upper = source + 1 + 4096 + 1024 * 1024 + derivatives
assert(upper < 32 * 1024 * 1024)
console.log(JSON.stringify({
  distanceModels: models,
  sourceCap: source,
  minimumCanonicalPixelBytes: 14,
  pixelBound: pixels,
  filteredBytesBound: filtered,
  allPngBytesBound: png,
  thermalSupportBytesBound: 3 * pixels,
  readmeBytes,
  manifestDominationBytes: upperManifestBytes,
  manifestBudget: 1024 * 1024,
  managedIncludingManifestUpperBound: upper,
  managedCap: 32 * 1024 * 1024,
  headroom: 32 * 1024 * 1024 - upper,
  bun: Bun.version,
  bunRevision: Bun.revision,
  architecture: process.arch,
  platform: process.platform,
  zlibCommit: process.versions.zlib,
  qualifiedSources,
}))
