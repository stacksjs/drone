import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { inflateSync } from 'node:zlib'
import { flightCaptureLimit, supportsSurveyRaster, surveyCaptureLimit } from '../resources/functions/drone/mapping/capture-limits'
import { routeModels } from '../resources/functions/drone/mapping/planner'
import { distanceModels } from '../resources/functions/drone/missions/plan'
import { publicSafetyEvidenceLimits, replayPublicSafetyRecording } from '../resources/functions/drone/public-safety/evidence'
import { examplePublicSafetyConfig } from '../resources/functions/drone/public-safety/fixtures'
import { planPublicSafetyMission } from '../resources/functions/drone/public-safety/planner'
import { simulatePublicSafety } from '../resources/functions/drone/public-safety/runtime'
import { renderPublicSafetyDataset } from '../resources/functions/drone/public-safety/export'
import { EXPECTED_BUN_VERSION } from './lib/bun-version'
// Explicit qualification for the documented pinned profile, not a flight or power-loss test.
// A version/source change requires reviewing the derivation before updating these assertions.
const project = resolve(import.meta.dir, '..')
const hash = (path: string) => createHash('sha256').update(readFileSync(resolve(project, path))).digest('hex')
assert.equal(Bun.version, EXPECTED_BUN_VERSION, 'Requalify the Bun compression implementation')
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
  'resources/functions/drone/public-safety/evidence.ts': '1d8a5557f1aedae66a5f063f08452524a8047d349e41d8ca042f2893ce9e3bce',
  'resources/functions/drone/public-safety/camera.ts': 'b38f628adf9ab036ffd1cba7c87789f0284949d2e7c0c88d3be6f8f2577189e7',
  'resources/functions/drone/public-safety/planner.ts': '1abefe65c82dc875539fea39d0365d8cc1a33c38e96a8ee20cfd70621337d04f',
  'resources/functions/drone/public-safety/runtime.ts': 'e843ad8f5706d8aa2da6da45d6866ec7b9e1d30da4ee9175712c6cc6353b0c7c',
  'resources/functions/drone/estimation/simulation-math.ts': 'd435d3af07746458dca1dbde8335a7141695178a28e7bd349e6883e2ce9d45f3',
  'resources/functions/drone/missions/plan.ts': 'c60dd7c70beeaf211df883e44510d888cfe8d845826f1738efb167b76ce68b81',
  'resources/functions/drone/mapping/planner.ts': '76f0f49d2adebc2f9f9900d0d236efb3caf7d39d128f75322008503357da8ded',
  'resources/functions/drone/mapping/runtime.ts': 'e2b4ba7104ae157bcd7a2524290705194333c060a69272d6f46997d8699766f8',
  'resources/functions/drone/mapping/capture-limits.ts': '4c2145b1a00f4e570ab911b35cabf493d18c1ebbe6d280c0d9769a42c221a860',
  'resources/functions/drone/mapping/camera.ts': '40f8e2ae2175e1fcc17802eb7cb1ab8ff2e2da77a9ac0fd0bd74b60f50cdabf0',
  'resources/functions/drone/mapping/exposure.ts': '2cf0371e4c40f7cfa31f85af55e9eadf97a6601e6f46a2e76f49126f520eb60e',
  'resources/functions/drone/mapping/mission-budget.ts': 'c1a3056662d0d23f4e80e781a6fb0a518c1e0703f8bb438a1d65e6534072425a',
} as const
for (const [path, expected] of Object.entries(qualifiedSources)) assert.equal(hash(path), expected, `Requalify changed source: ${path}`)
const text = 'a'.repeat(256)
assert.equal(surveyCaptureLimit, 256, 'Requalify capture count, ID width and managed derivative budget')
const count = surveyCaptureLimit
// Preserve the calibrated rays while varying the output raster. Only the
// owned midpoint camera may opt into the larger mapping profile.
function incidentRaster(width: number, height: number) {
  const config = examplePublicSafetyConfig()
  const { output } = config.survey.calibration
  for (const { pixel } of config.survey.heldOut) {
    pixel[0] *= width / output.width
    pixel[1] *= height / output.height
  }
  Object.assign(output, { width, height })
  return config
}
const largest = incidentRaster(256, 256)
const farm = incidentRaster(640, 480)
assert.equal(flightCaptureLimit(largest.survey.calibration.output), count)
assert(supportsSurveyRaster(farm.survey.calibration.output))
assert(!supportsSurveyRaster(farm.survey.calibration.output, false))
assert.equal(flightCaptureLimit(farm.survey.calibration.output), 54)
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
const models = ['scaled', 'legacy-scaled', 'direct'] as const
for (const model of models) {
  planPublicSafetyMission(largest, model)
  for (const config of [incidentRaster(257, 256), farm])
    assert.throws(() => planPublicSafetyMission(config, model), /synthetic raster budget/)
  for (const option of [{ simulatorSplit: true }, { deadlineModel: 'ground-settle' }, { simulationMath: 'scaled-tilt-v1' }]) {
    const config = { ...largest, survey: { ...largest.survey, ...option } }
    assert.throws(() => planPublicSafetyMission(config, model), /requires .*campaign/)
  }
  const run = simulatePublicSafety({ seconds: 10 }, model)
  const data = await renderPublicSafetyDataset(run)
  assert.equal(run.plan.survey.routeModel, model === 'scaled' ? 'vertical' : undefined)
  assert.deepEqual(routeModels(run.plan.survey), model === 'scaled' ? ['scaled'] : ['legacy-scaled', 'direct'])
  assert(!Object.hasOwn(run.survey.plan, 'sortie'))
  assert.equal(run.survey.version, 1)
  assert(!Object.hasOwn(run.survey, 'readoutUs'))
  assert(run.survey.captures.every(frame => !Object.hasOwn(frame, 'readoutUs')))
  assert(run.survey.captures.length <= count)
  assert.equal(run.captures.length, run.survey.captures.length)
  assert.equal(data.files.length, 3 * run.captures.length + 2)
  for (const [index, frame] of run.survey.captures.entries()) {
    assert.equal(frame.id, `photo-${String(index + 1).padStart(4, '0')}`)
    const pixels = frame.width * frame.height
    const numeric = run.captures[index]!
    assert(frame.width >= 16 && numeric.width === frame.width && numeric.height === frame.height)
    assert.equal(frame.rgba.length, 4 * pixels)
    assert(frame.rgba.every((value, i) => i % 4 !== 3 || value === 255))
    assert.equal(numeric.thermalCentiKelvin.length, pixels)
    assert.equal(numeric.support.length, pixels)
    for (const [suffix, size] of [['thermal-u16le', 2 * pixels], ['support-u8', pixels]] as const) {
      const plane = data.files.find(item => item.path === `images/${frame.id}.${suffix}`)
      assert(plane?.contents instanceof Uint8Array && plane.contents.byteLength === size)
    }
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
  distanceModels,
  surveyModels: models,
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
