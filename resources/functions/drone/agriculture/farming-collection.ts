import type { AgricultureConfig, AgricultureLayer, AgricultureRun, AgricultureScenario } from './types'
import type { MissionSnapshot } from '../missions/engine'
import type { FarmingProducerObservation } from './farming-producer'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, opendir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { readMissionFile } from '../missions/files'
import { assertMissionSimulationOrigin } from '../missions/simulation'
import { compileSurveyMission } from '../mapping/runtime'
import { surveyDatasetLimits } from '../mapping/quality'
import { agricultureEvidenceLimits, agricultureRecordingJson, parseAgricultureRecording, validateAgricultureRun } from './evidence'
import { buildAgricultureDataset, writeAgricultureDataset } from './export'
import { farmingProducerSourcePaths, observeFarmingProducer } from './farming-producer'
import { processAgriculture } from './layer'
import { createAgriculturePlan } from './planner'
import { agricultureScenarios, simulateAgriculture } from './runtime'

export interface FarmingCollectionRequest {
  version: 1
  operation: 'agriculture-synthetic-collection'
  requestId: string
  context: { farmId: number, fieldId: number, declarationId: string }
  geometry: {
    frame: 'LOCAL_NED'
    horizontalUnit: 'm'
    heightDatum: 'WGS84_ELLIPSOID'
    evidence: 'operator-declared-metric'
    sourceReference: string
  }
  simulation: {
    visitId: string
    scenario: AgricultureScenario
    seconds: number
  }
  config: AgricultureConfig
}

export interface FarmingCollectionRecord {
  version: 1
  kind: 'farming-synthetic-collection-preview'
  operation: 'agriculture-synthetic-collection'
  requestId: string
  context: FarmingCollectionRequest['context']
  geometry: FarmingCollectionRequest['geometry']
  source: { encoding: 'utf-8', byteLength: number, sha256: string }
  producer: { path: 'attempt/producer.json', byteLength: number, sha256: string, evidence: 'observed-software-content-identities' }
  simulation: FarmingCollectionRequest['simulation']
  outcome: {
    status: AgricultureRun['status']
    reason: string
    captures: number
    boardNeutral: true
    lastMissionResult: MissionSnapshot
    compactMissionReplayPerformed: true
  }
  dataset: {
    manifestPath: 'dataset/manifest.json'
    manifestByteLength: number
    manifestSha256: string
    recordingPath: 'dataset/recording.json'
    recordingByteLength: number
    recordingSha256: string
  }
  layer: AgricultureLayer
  synthetic: true
  ownershipVerified: false
  geometryVerified: false
  physicalFlightEnabled: false
  physicalCalibrationVerified: false
  physicalAgronomyVerified: false
  dispatchPerformed: false
  operationalMissionCompleted: false
  fullSensorReplayPerformed: false
}
export interface FarmingCollectionDelivery {
  version: 1
  kind: 'farming-synthetic-collection-delivery'
  record: FarmingCollectionRecord
  attempt: { manifestPath: 'attempt/manifest.json', manifestByteLength: number, manifestSha256: string }
}

function unavailable(): never { throw new Error('farming-collection-unavailable') }
function hash(value: string | Uint8Array): string { return createHash('sha256').update(value).digest('hex') }
function ordinary(value: unknown, active = new Set<object>()): void {
  if (typeof value === 'number') { if (!Number.isFinite(value)) unavailable(); return }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value !== 'object' || active.has(value)) unavailable()
  const array = Array.isArray(value)
  if (Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype)) unavailable()
  active.add(value)
  const descriptors = Object.getOwnPropertyDescriptors(value)
  const keys = Reflect.ownKeys(descriptors)
  if (array) {
    const length = Object.getOwnPropertyDescriptor(value, 'length')
    if (!length || !Object.hasOwn(length, 'value') || !Number.isSafeInteger(length.value) || length.value < 0 || keys.length !== length.value + 1) unavailable()
    for (let index = 0; index < length.value; index++) if (!Object.hasOwn(descriptors, String(index))) unavailable()
  }
  for (const key of keys) {
    if (array && key === 'length') continue
    if (typeof key !== 'string') unavailable()
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) unavailable()
    if (array && (!/^(?:0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length)) unavailable()
    ordinary(descriptor.value, active)
  }
  active.delete(value)
}
function json(value: unknown, maxBytes: number, pretty = false): string {
  ordinary(value)
  const text = JSON.stringify(value, null, pretty ? 2 : undefined) + '\n'
  if (Buffer.byteLength(text) > maxBytes) throw new RangeError('farming-collection-limit')
  return text
}

function invalid(): never { throw new TypeError('farming-collection-input') }
function fields(value: unknown, names: readonly string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) invalid()
  const keys = Object.keys(value)
  if (keys.length !== names.length || keys.some(key => !names.includes(key))) invalid()
}
function identifier(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(value)) invalid()
}
function rowId(value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) invalid()
}
function declaration(text: string): { request: FarmingCollectionRequest, bytes: Uint8Array } {
  if (typeof text !== 'string' || text.length === 0) invalid()
  if (text.length > 262144) throw new RangeError('farming-collection-limit')
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code >= 0xD800 && code <= 0xDBFF) {
      const low = text.charCodeAt(++index)
      if (!(low >= 0xDC00 && low <= 0xDFFF)) invalid()
    }
    else if (code >= 0xDC00 && code <= 0xDFFF) invalid()
  }
  let bytes: Uint8Array
  try { bytes = new TextEncoder().encode(text) }
  catch { return unavailable() }
  if (bytes.byteLength > 262144) throw new RangeError('farming-collection-limit')
  let input: unknown
  try { input = JSON.parse(text) }
  catch { return invalid() }
  fields(input, ['version', 'operation', 'requestId', 'context', 'geometry', 'simulation', 'config'])
  if (input.version !== 1 || input.operation !== 'agriculture-synthetic-collection') invalid()
  const requestId = input.requestId
  identifier(requestId)
  const context = input.context
  fields(context, ['farmId', 'fieldId', 'declarationId'])
  const { farmId, fieldId, declarationId } = context
  rowId(farmId); rowId(fieldId); identifier(declarationId)
  const geometry = input.geometry
  fields(geometry, ['frame', 'horizontalUnit', 'heightDatum', 'evidence', 'sourceReference'])
  if (geometry.frame !== 'LOCAL_NED' || geometry.horizontalUnit !== 'm' || geometry.heightDatum !== 'WGS84_ELLIPSOID' || geometry.evidence !== 'operator-declared-metric') invalid()
  const sourceReference = geometry.sourceReference
  identifier(sourceReference)
  const simulation = input.simulation
  fields(simulation, ['visitId', 'scenario', 'seconds'])
  const { visitId, scenario, seconds } = simulation
  identifier(visitId)
  if (!agricultureScenarios.includes(scenario as AgricultureScenario) || typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < 8 || seconds > 120) invalid()
  return {
    request: {
      version: 1, operation: 'agriculture-synthetic-collection', requestId,
      context: { farmId, fieldId, declarationId },
      geometry: { frame: 'LOCAL_NED', horizontalUnit: 'm', heightDatum: 'WGS84_ELLIPSOID', evidence: 'operator-declared-metric', sourceReference },
      simulation: { visitId, scenario: scenario as AgricultureScenario, seconds },
      config: input.config as AgricultureConfig,
    },
    bytes,
  }
}

function simulationConfig(config: AgricultureConfig) {
  const plan = createAgriculturePlan(config)
  assertMissionSimulationOrigin(compileSurveyMission(plan.survey).origin)
  const calibration = plan.survey.config.calibration
  if (plan.config.radiometry.evidence !== 'synthetic' || calibration.evidence !== 'synthetic' || calibration.output.width * calibration.output.height > agricultureEvidenceLimits.pixels || calibration.timing.clockUncertaintyMs > surveyDatasetLimits.clockUncertaintyMs) throw new Error('Unexecutable collection configuration')
  return plan.config
}

function collectionRecord(request: FarmingCollectionRequest, bytes: Uint8Array, run: AgricultureRun, layer: AgricultureLayer, producerJson: string, recording: string): FarmingCollectionRecord {
  const last = run.survey.trace.rows.at(-1)?.result
  if (run.survey.boardNeutral !== true || !last) return unavailable()
  if (run.status === 'incomplete') {
    if (!['ready', 'running', 'paused'].includes(last.state)) return unavailable()
  }
  else if (last.state !== run.status || last.targetM !== null) return unavailable()
  return {
    version: 1, kind: 'farming-synthetic-collection-preview', operation: 'agriculture-synthetic-collection', requestId: request.requestId,
    context: request.context, geometry: request.geometry,
    source: { encoding: 'utf-8', byteLength: bytes.byteLength, sha256: hash(bytes) },
    producer: { path: 'attempt/producer.json', byteLength: Buffer.byteLength(producerJson), sha256: hash(producerJson), evidence: 'observed-software-content-identities' },
    simulation: request.simulation,
    outcome: { status: run.status, reason: run.reason, captures: run.captures.length, boardNeutral: true, lastMissionResult: structuredClone(last), compactMissionReplayPerformed: true },
    // These preflight placeholders allow for the maximum admitted marker size before publication.
    dataset: { manifestPath: 'dataset/manifest.json', manifestByteLength: 16777216, manifestSha256: '0'.repeat(64), recordingPath: 'dataset/recording.json', recordingByteLength: Buffer.byteLength(recording), recordingSha256: hash(recording) },
    layer, synthetic: true, ownershipVerified: false, geometryVerified: false, physicalFlightEnabled: false, physicalCalibrationVerified: false, physicalAgronomyVerified: false, dispatchPerformed: false, operationalMissionCompleted: false, fullSensorReplayPerformed: false,
  }
}

function collectionAttempt(record: FarmingCollectionRecord, requestJson: string, producerJson: string, datasetManifest: string) {
  record.dataset.manifestByteLength = Buffer.byteLength(datasetManifest)
  record.dataset.manifestSha256 = hash(datasetManifest)
  const entries = [
    { path: 'request.json', contents: requestJson },
    { path: 'producer.json', contents: producerJson },
    { path: 'result.json', contents: json(record, 16776192) },
    { path: 'dataset-manifest.json', contents: datasetManifest },
  ]
  const manifestJson = json({
    version: 1, kind: 'farming-synthetic-collection-attempt', requestId: record.requestId, visitId: record.simulation.visitId,
    evidence: 'owned-agriculture-physics-simulation', status: record.outcome.status, reason: record.outcome.reason, synthetic: true, physicalFlightEnabled: false,
    contentAuthentication: 'unsigned-content-hashes',
    files: entries.map(entry => ({ path: entry.path, byteLength: Buffer.byteLength(entry.contents), sha256: hash(entry.contents) })),
  }, 16384, true)
  const attempt = { manifestPath: 'attempt/manifest.json' as const, manifestByteLength: Buffer.byteLength(manifestJson), manifestSha256: hash(manifestJson) }
  return { entries, manifestJson, attempt }
}

/** Retain an owned synthetic collection. The host provisions the private parent, never a remote declaration. */
export async function collectFarmingObservation(requestJson: string, directory: string): Promise<FarmingCollectionDelivery> {
  const { request, bytes } = declaration(requestJson)
  if (typeof structuredClone !== 'function') return unavailable()
  try { request.config = simulationConfig(request.config) }
  catch { throw new Error('farming-collection-rejected') }
  if (typeof directory !== 'string' || directory.length < 1 || directory.length > 4096 || directory.includes('\0')) invalid()
  try {
    const root = resolve(directory)
    const before = await observeFarmingProducer()
    const producer: FarmingProducerObservation = { ...before, observationInterval: 'before-collection-and-after-dataset-readback', observationsUnchanged: true }
    // This private intended document is published only after the matching second observation.
    const producerJson = json(producer, 131072)
    await mkdir(root, { mode: 0o700 })
    let recording: string
    {
      const generated = validateAgricultureRun(simulateAgriculture({ config: request.config, ...request.simulation }))
      recording = agricultureRecordingJson(generated)
    }
    const run = parseAgricultureRecording(recording)
    const layer = processAgriculture(run)
    const record = collectionRecord(request, bytes, run, layer, producerJson, recording)
    json(record, 16776192)
    const dataset = await writeAgricultureDataset(join(root, 'dataset'), run)
    // Read back sequentially. These compare exact retained bytes, not only intended in-memory hashes.
    if (await readMissionFile(join(root, 'dataset/recording.json'), { maxBytes: 16777216, preserveBom: true }) !== recording) return unavailable()
    if (await readMissionFile(join(root, 'dataset/layer.json'), { maxBytes: 16777216, preserveBom: true }) !== json(layer, 16777216, true)) return unavailable()
    const datasetManifest = await readMissionFile(join(root, 'dataset/manifest.json'), { maxBytes: 16777216, preserveBom: true })
    if (hash(datasetManifest) !== dataset.manifestSha256) return unavailable()
    const after = await observeFarmingProducer()
    if (JSON.stringify(before) !== JSON.stringify(after)) return unavailable()
    const { entries, manifestJson, attempt } = collectionAttempt(record, requestJson, producerJson, datasetManifest)
    const delivery: FarmingCollectionDelivery = { version: 1, kind: 'farming-synthetic-collection-delivery', record, attempt }
    json(delivery, 16777216)
    await writeCompletedArtifact(join(root, 'attempt'), entries, manifestJson)
    if (await readMissionFile(join(root, 'attempt/manifest.json'), { maxBytes: 16384, preserveBom: true }) !== manifestJson) return unavailable()
    return delivery
  }
  catch (error) {
    if (error instanceof RangeError && error.message === 'farming-collection-limit') throw error
    return unavailable()
  }
}

export interface FarmingCollectionVerification {
  version: 1
  kind: 'farming-synthetic-collection-verification'
  attempt: FarmingCollectionDelivery['attempt']
  record: FarmingCollectionRecord
  verifiedDatasetFiles: number
  producerAuthenticated: false
}

function sha256(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

function identityLength(value: unknown, maximum: number, path?: string): number {
  fields(value, path === undefined ? ['sha256', 'byteLength'] : ['path', 'sha256', 'byteLength'])
  const length = value.byteLength
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 1 || length > maximum || !sha256(value.sha256) || (path !== undefined && path !== value.path)) return unavailable()
  return length
}

function checkProducer(text: string) {
  const source: unknown = JSON.parse(text)
  if (json(source, 131072) !== text) return unavailable()
  fields(source, ['version', 'evidence', 'authenticatedExecution', 'loadedGraphAttested', 'process', 'implementation', 'observationInterval', 'observationsUnchanged'])
  if (source.version !== 1 || source.evidence !== 'observed-software-content-identities' || source.authenticatedExecution !== false || source.loadedGraphAttested !== false
    || source.observationInterval !== 'before-collection-and-after-dataset-readback' || source.observationsUnchanged !== true) return unavailable()
  const runtime = source.process
  fields(runtime, ['runtime', 'version', 'revision', 'standalone', 'executable'])
  if (runtime.runtime !== 'bun' || typeof runtime.standalone !== 'boolean'
    || ![runtime.version, runtime.revision].every(value => typeof value === 'string' && /^[\x21-\x7E]{1,128}$/.test(value))) return unavailable()
  identityLength(runtime.executable, 256 * 1024 * 1024)
  const implementation = source.implementation
  if (runtime.standalone) {
    fields(implementation, ['method'])
    if (implementation.method !== 'observed-standalone-process-executable') return unavailable()
  }
  else {
    fields(implementation, ['method', 'profile', 'files'])
    const files = implementation.files
    if (implementation.method !== 'observed-declared-source-files' || implementation.profile !== 'farming-collection-source-v1'
      || !Array.isArray(files) || files.length !== farmingProducerSourcePaths.length) return unavailable()
    let remaining = 8 * 1024 * 1024
    for (const [index, path] of farmingProducerSourcePaths.entries())
      remaining -= identityLength(files[index], remaining, path)
  }
}

async function expectEvidenceFile(path: string, contents: string | Uint8Array) {
  const expected = typeof contents === 'string' ? Buffer.from(contents, 'utf8') : contents
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    const start = await file.stat()
    if (!start.isFile() || start.size !== expected.length) return unavailable()
    const chunk = Buffer.alloc(64 * 1024)
    let offset = 0
    while (offset < expected.length) {
      const { bytesRead } = await file.read(chunk, 0, Math.min(chunk.length, expected.length - offset), null)
      if (!bytesRead || chunk.subarray(0, bytesRead).compare(expected.subarray(offset, offset + bytesRead)) !== 0) return unavailable()
      offset += bytesRead
    }
    const { bytesRead } = await file.read(chunk, 0, 1, null)
    const end = await file.stat()
    if (bytesRead || start.size !== end.size || start.mtimeMs !== end.mtimeMs || start.ctimeMs !== end.ctimeMs) return unavailable()
  }
  finally { await file.close() }
}

async function directoryIdentity(path: string) {
  const info = await lstat(path)
  if (!info.isDirectory()) return unavailable()
  return [info.dev, info.ino, info.mtimeMs, info.ctimeMs].join(':')
}

async function expectDirectoryContents(path: string, names: string[]) {
  const directory = await opendir(path)
  const expected = new Set(names)
  for await (const entry of directory)
    if (!expected.delete(entry.name)) return unavailable()
  if (expected.size) return unavailable()
}

/** Read and recompute a retained v1 collection in an operator-controlled directory. */
export async function verifyFarmingCollection(directory: string, expectedAttemptSha256: string): Promise<FarmingCollectionVerification> {
  try {
    if (typeof directory !== 'string' || !directory.length || directory.length > 4096 || directory.includes('\0') || !sha256(expectedAttemptSha256)) return unavailable()
    const root = resolve(directory), attemptDir = join(root, 'attempt'), datasetDir = join(root, 'dataset')
    const paths = [root, attemptDir, datasetDir, join(datasetDir, 'bands'), join(datasetDir, 'images')]
    const before: string[] = []
    for (const path of paths) before.push(await directoryIdentity(path))

    const markerPath = join(attemptDir, 'manifest.json')
    const marker = await readMissionFile(markerPath, { maxBytes: 16384, preserveBom: true })
    if (hash(marker) !== expectedAttemptSha256) return unavailable()
    const requestJson = await readMissionFile(join(attemptDir, 'request.json'), { maxBytes: 262144, preserveBom: true })
    const { request, bytes } = declaration(requestJson)
    const producerJson = await readMissionFile(join(attemptDir, 'producer.json'), { maxBytes: 131072, preserveBom: true })
    checkProducer(producerJson)

    const recording = await readMissionFile(join(datasetDir, 'recording.json'), { maxBytes: 16777216, preserveBom: true })
    const run = parseAgricultureRecording(recording)
    const lastMs = run.survey.trace.rows.at(-1)?.observation.nowMs
    const requestedMs = request.simulation.seconds * 1000
    if (run.visitId !== request.simulation.visitId || run.scenario !== request.simulation.scenario || lastMs === undefined
      || lastMs > requestedMs || (run.status === 'incomplete' && lastMs !== requestedMs)
      || JSON.stringify(run.plan.config) !== JSON.stringify(simulationConfig(request.config))) return unavailable()

    const dataset = await buildAgricultureDataset(run)
    const record = collectionRecord(request, bytes, run, dataset.layer, producerJson, recording)
    const rebuilt = collectionAttempt(record, requestJson, producerJson, dataset.manifestJson)
    if (rebuilt.manifestJson !== marker) return unavailable()

    await expectDirectoryContents(root, ['attempt', 'dataset'])
    await expectDirectoryContents(attemptDir, ['manifest.json', ...rebuilt.entries.map(entry => entry.path)])
    await expectDirectoryContents(datasetDir, ['manifest.json', 'bands', 'images', ...dataset.entries.filter(entry => !entry.path.includes('/')).map(entry => entry.path)])
    for (const folder of ['bands', 'images']) {
      const prefix = `${folder}/`
      await expectDirectoryContents(join(datasetDir, folder), dataset.entries.filter(entry => entry.path.startsWith(prefix)).map(entry => entry.path.slice(prefix.length)))
    }
    for (const entry of rebuilt.entries) await expectEvidenceFile(join(attemptDir, entry.path), entry.contents)
    for (const entry of dataset.entries) await expectEvidenceFile(join(datasetDir, entry.path), entry.contents)
    await expectEvidenceFile(join(datasetDir, 'manifest.json'), dataset.manifestJson)
    await expectEvidenceFile(markerPath, marker)
    for (const [index, path] of paths.entries())
      if (await directoryIdentity(path) !== before[index]) return unavailable()

    const verification: FarmingCollectionVerification = {
      version: 1, kind: 'farming-synthetic-collection-verification', attempt: rebuilt.attempt, record,
      verifiedDatasetFiles: dataset.entries.length, producerAuthenticated: false,
    }
    json(verification, 16777216)
    return verification
  }
  catch { throw new Error('farming-collection-verification-unavailable') }
}
