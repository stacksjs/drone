import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sha256Hex as sha256 } from '../../resources/functions/drone/shared/digest'
import { EXPECTED_BUN_VERSION } from '../lib/bun-version'

const MAX_STDIN_BYTES = 32 * 1024 * 1024

async function readStdinText(maxBytes = MAX_STDIN_BYTES): Promise<string> {
  const reader = Bun.stdin.stream().getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new Error(`CLI stdin exceeded ${maxBytes} bytes`)
      }
      chunks.push(value)
    }
  }
  finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength }
  return new TextDecoder('utf-8', { fatal: true }).decode(merged)
}

function assertByteLimit(raw: string | Buffer, maxBytes: number, label: string): void {
  const bytes = typeof raw === 'string' ? Buffer.byteLength(raw, 'utf8') : raw.length
  assert(bytes <= maxBytes, `${label} exceeded ${maxBytes} bytes (${bytes})`)
}

/** Verifies compact JSON stdout and enforces `physicalFlightEnabled === false` when present or required. */
export function verifyCliJsonOutput(text: string, options: { requirePhysicalDisabled?: boolean } = {}): Record<string, unknown> {
  const trimmed = text.trim()
  if (!trimmed) throw new Error('CLI output is empty')
  let parsed: unknown
  try { parsed = JSON.parse(trimmed) }
  catch (error) { throw new Error(`CLI output is not valid JSON: ${error instanceof Error ? error.message : String(error)}`) }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('CLI output JSON must be an object')
  }
  const record = parsed as Record<string, unknown>
  if (Object.hasOwn(record, 'physicalFlightEnabled') && record.physicalFlightEnabled !== false) {
    throw new Error('CLI output reported physicalFlightEnabled !== false')
  }
  if (options.requirePhysicalDisabled && record.physicalFlightEnabled !== false) {
    throw new Error('CLI output omitted required physicalFlightEnabled: false')
  }
  return record
}

if (import.meta.main) {
const [command, ...args] = process.argv.slice(2)

switch (command) {
  case 'mission-extract': {
    const [tracePath, nowMsText, outPath] = args
    assert(tracePath && nowMsText && outPath, 'Usage: mission-extract <trace.json> <nowMs> <out.json>')
    const nowMs = Number(nowMsText)
    assert(Number.isFinite(nowMs), `Invalid nowMs: ${nowMsText}`)
    const trace = JSON.parse(readFileSync(tracePath, 'utf8')) as { rows: { observation: { nowMs: number } }[] }
    const match = trace.rows.find(row => row.observation.nowMs === nowMs)
    assert(match, `Missing observation at nowMs=${nowMs}`)
    writeFileSync(outPath, JSON.stringify(match.observation))
    break
  }

  case 'v2-mission-extract': {
    const [root] = args
    assert(root, 'Usage: v2-mission-extract <root-prefix>')
    const trace = JSON.parse(readFileSync(`${root}-source/mission.json`, 'utf8')) as { rows: { observation: { nowMs: number } }[] }
    assert(trace.rows.length > 21, 'Expected at least 22 rows in v2 mission trace')
    writeFileSync(`${root}-epoch.txt`, String(trace.rows[10]!.observation.nowMs))
    writeFileSync(`${root}-recover.json`, JSON.stringify(trace.rows[20]!.observation))
    writeFileSync(`${root}-resume.json`, JSON.stringify(trace.rows[21]!.observation))
    break
  }

  case 'patrol-simulate': {
    const [summaryPath, expectedStatus, expectedFlightsText] = args
    assert(summaryPath && expectedStatus, 'Usage: patrol-simulate <summary.json> <status> [flights]')
    const text = await readStdinText()
    const summary = JSON.parse(text) as { status: string, physicalFlightEnabled: boolean, flights?: unknown[] }
    assert.equal(text, readFileSync(summaryPath, 'utf8'), 'Patrol stdout must match saved summary.json')
    assert.equal(summary.status, expectedStatus)
    assert.equal(summary.physicalFlightEnabled, false)
    if (expectedFlightsText !== undefined)
      assert.equal(summary.flights?.length, Number(expectedFlightsText))
    break
  }

  case 'patrol-replay': {
    const [expectedStatus, expectedFlightsText] = args
    assert(expectedStatus, 'Usage: patrol-replay <status> [flights]')
    const result = JSON.parse(await readStdinText()) as {
      verified: boolean
      comparison: string
      authentication: string
      runtimeStateRestored: boolean
      fullTraceVerified: boolean
      physicalFlightEnabled: boolean
      summary: { status: string, flights?: unknown[] }
    }
    assert.equal(result.verified, true)
    assert.equal(result.comparison, 'exact-compact-summary-json')
    assert.equal(result.authentication, 'unsigned-consistency')
    assert.equal(result.runtimeStateRestored, false)
    assert.equal(result.fullTraceVerified, false)
    assert.equal(result.physicalFlightEnabled, false)
    assert.equal(result.summary.status, expectedStatus)
    if (expectedFlightsText !== undefined)
      assert.equal(result.summary.flights?.length, Number(expectedFlightsText))
    break
  }

  case 'cargo-load': {
    const [file, scenario] = args
    assert(file && scenario, 'Usage: cargo-load <result.json> <scenario>')
    const raw = readFileSync(file, 'utf8')
    assertByteLimit(raw, 16384, 'cargo-load output')
    const s = JSON.parse(raw) as {
      scenario: string
      status: string
      physicalFlightEnabled: boolean
      boardOutputsInhibited: boolean
      capabilities: Record<string, boolean>
      final: { landingPerformed: boolean }
    }
    assert.equal(s.scenario, scenario)
    assert.equal(s.status, scenario === 'link-loss' ? 'unqualified' : 'characterized')
    assert.equal(s.physicalFlightEnabled, false)
    assert.equal(s.boardOutputsInhibited, true)
    assert.equal(Object.values(s.capabilities).some(Boolean), false)
    assert.equal(s.final.landingPerformed, false)
    break
  }

  case 'environment': {
    const [file, directory, profile] = args
    assert(file && directory && profile, 'Usage: environment <summary.json> <dir> <profile>')
    const raw = readFileSync(file, 'utf8')
    assertByteLimit(raw, 16384, 'environment summary')
    const s = JSON.parse(raw) as {
      profile: string
      qualified: boolean
      physicalFlightEnabled: boolean
      nativeMissionState: string
      dataset: { files: number, manifestSha256: string, bytes: number }
    }
    const manifestRaw = readFileSync(join(directory, 'manifest.json'), 'utf8')
    const manifest = JSON.parse(manifestRaw) as {
      summary: { dataset: unknown }
      contentAuthentication: string
      files: { path: string, byteLength: number, sha256: string }[]
    }
    assert.equal(s.profile, profile)
    assert.equal(s.qualified, true)
    assert.equal(s.physicalFlightEnabled, false)
    assert.equal(s.nativeMissionState, profile === 'nominal' ? 'completed' : 'aborted')
    assert.equal(s.dataset.files, 5)
    assert.equal(s.dataset.manifestSha256, sha256(manifestRaw))
    assert.equal(manifest.summary.dataset, null)
    assert.equal(manifest.contentAuthentication, 'unsigned-content-hashes')
    let bytes = Buffer.byteLength(manifestRaw, 'utf8')
    for (const entry of manifest.files) {
      const data: Buffer = readFileSync(join(directory, entry.path))
      assert.equal(data.byteLength, entry.byteLength)
      assert.equal(sha256(data), entry.sha256)
      bytes += data.byteLength
    }
    assert.equal(bytes, s.dataset.bytes)
    assert(bytes <= 16_777_216)
    break
  }

  case 'cinema': {
    const [file, scenario, expected] = args
    assert(file && scenario && expected, 'Usage: cinema <result.json> <scenario> <expectedExit>')
    const raw = readFileSync(file, 'utf8')
    assertByteLimit(raw, 16384, 'cinema output')
    const s = JSON.parse(raw) as {
      scenario: string
      status: string
      physicalFlightEnabled: boolean
      physicalGimbalActuationEnabled: boolean
      identityAuthenticated: boolean
      mission: { boardNeutral: boolean }
      captures: { state: string, postStepAdmission: string, quality: { qualified: boolean } }[]
    }
    assert.equal(s.scenario, scenario)
    assert.equal(s.status, expected === '0' ? 'completed' : 'halted')
    assert.equal(s.physicalFlightEnabled, false)
    assert.equal(s.physicalGimbalActuationEnabled, false)
    assert.equal(s.identityAuthenticated, false)
    assert.equal(s.mission.boardNeutral, true)
    if (expected === '0') {
      assert.equal(s.captures.length, 3)
      for (const capture of s.captures) {
        assert.equal(capture.state, 'confirmed')
        assert.equal(capture.postStepAdmission, 'valid')
        assert.equal(capture.quality.qualified, true)
      }
    }
    break
  }

  case 'cinema-counted': {
    const [file, scenario] = args
    assert(file && scenario, 'Usage: cinema-counted <result.json> <scenario>')
    const raw = readFileSync(file, 'utf8')
    assertByteLimit(raw, 16384, 'cinema-counted output')
    assert(raw.endsWith('\n') && raw.split('\n').length === 2, 'Expected single-line NDJSON output')
    const s = JSON.parse(raw) as {
      version: number
      evidence: string
      run: {
        version: number
        scenario: string
        status: string
        reason: string
        physicalFlightEnabled: boolean
        physicalGimbalActuationEnabled: boolean
        identityAuthenticated: boolean
      }
      translation: {
        version: number
        smoothnessQualified: boolean
        metrics: {
          nominalWitness?: string
          captureForwardDisplacementM?: number
          captureForwardSpeedMps?: number[]
          sourceMotionWitness?: string
          firstExposureForwardDisplacementM?: number
          firstExposureForwardSpeedMps?: number
        }
      }
      mission: { version: number, state: string, reason: string, boardNeutral: boolean }
      encoderMethod: { method: string }
      evaluation: { qualified: boolean }
      captures: {
        state: string
        reason?: string
        postStepAdmission?: string
        acknowledgedAtMs?: number | null
        receivedAtMs?: number | null
        quality?: { qualified: boolean }
      }[]
    }
    assert.equal(s.version, 1)
    assert.equal(s.evidence, 'owned-counted-cinema-cli-summary')
    assert.equal(s.run.version, 4)
    assert.equal(s.run.scenario, scenario)
    assert.equal(s.translation.version, 3)
    assert.equal(s.mission.version, 4)
    assert.equal(s.encoderMethod.method, 'count-difference-v1')
    assert.equal(s.run.physicalFlightEnabled, false)
    assert.equal(s.run.physicalGimbalActuationEnabled, false)
    assert.equal(s.run.identityAuthenticated, false)
    assert.equal(s.mission.boardNeutral, true)
    assert.equal(s.translation.smoothnessQualified, false)
    if (scenario === 'nominal') {
      assert.equal(s.run.status, 'completed')
      assert.equal(s.run.reason, 'qualified')
      assert.equal(s.mission.state, 'completed')
      assert.equal(s.mission.reason, 'landed')
      assert.equal(s.evaluation.qualified, true)
      assert.equal(s.translation.metrics.nominalWitness, 'satisfied')
      assert((s.translation.metrics.captureForwardDisplacementM ?? 0) >= 0.5)
      assert(!(s.translation.metrics.captureForwardSpeedMps ?? []).some(v => v <= 0))
      assert.equal(s.captures.length, 3)
      for (const capture of s.captures) {
        assert.equal(capture.state, 'confirmed')
        assert.equal(capture.postStepAdmission, 'valid')
        assert.equal(capture.quality?.qualified, true)
      }
    }
    else {
      assert.equal(s.run.status, 'halted')
      assert.equal(s.run.reason, 'gimbal-source-expired')
      assert.equal(s.mission.state, 'aborted')
      assert.equal(s.mission.reason, 'operator-abort')
      assert.equal(s.evaluation.qualified, false)
      assert.equal(s.translation.metrics.sourceMotionWitness, 'satisfied')
      assert((s.translation.metrics.firstExposureForwardDisplacementM ?? 0) > 0)
      assert((s.translation.metrics.firstExposureForwardSpeedMps ?? 0) > 0)
      assert.equal(s.captures.length, 1)
      assert.equal(s.captures[0]!.state, 'uncertain')
      assert.equal(s.captures[0]!.reason, 'gimbal-source-expired')
      assert.equal(s.captures[0]!.acknowledgedAtMs, null)
      assert.equal(s.captures[0]!.receivedAtMs, null)
    }
    break
  }

  case 'farming-plan': {
    const [resultPath, expectedSha256] = args
    assert(resultPath && expectedSha256, 'Usage: farming-plan <result.json> <expectedSha256>')
    const raw = readFileSync(resultPath, 'utf8')
    assertByteLimit(raw, 524_288, 'farming-plan wire')
    assert(raw.endsWith('\n') && raw.split('\n').length === 2, 'Expected single-line JSON wire')
    const p = JSON.parse(raw) as {
      version: number
      kind: string
      status: string
      source: { sha256: string, byteLength: number }
      plan: { survey: { lanes: unknown[], areaM2: number } }
      ownershipVerified: boolean
      geometryVerified: boolean
      physicalFlightEnabled: boolean
      observationPerformed: boolean
      dispatchPerformed: boolean
    }
    const area = p.plan.survey.areaM2
    assert.equal(p.version, 1)
    assert.equal(p.kind, 'farming-observation-planning-preview')
    assert.equal(p.status, 'planned')
    assert.equal(p.source.sha256, expectedSha256)
    assert.equal(p.source.byteLength, 4745)
    assert.equal(p.plan.survey.lanes.length, 5)
    assert(typeof area === 'number' && Number.isFinite(area) && Math.abs(area - 2.56) <= 64 * Number.EPSILON * 2.56)
    for (const flag of [p.ownershipVerified, p.geometryVerified, p.physicalFlightEnabled, p.observationPerformed, p.dispatchPerformed])
      assert.equal(flag, false)
    break
  }

  case 'farming-collect': {
    const raw = readFileSync('result.json')
    assertByteLimit(raw, 16_777_216, 'farming-collect wire')
    assert.equal(raw.toString('utf8').split('\n').length, 2)
    const p = JSON.parse(raw.toString('utf8')) as {
      version: number
      kind: string
      attempt: { manifestPath: string, manifestByteLength: number, manifestSha256: string }
      record: {
        synthetic: boolean
        ownershipVerified: boolean
        geometryVerified: boolean
        physicalFlightEnabled: boolean
        physicalCalibrationVerified: boolean
        physicalAgronomyVerified: boolean
        dispatchPerformed: boolean
        operationalMissionCompleted: boolean
        fullSensorReplayPerformed: boolean
        outcome: { status: string, boardNeutral: boolean, captures: number, lastMissionResult: { state: string, targetM: unknown } }
        layer: { cells: unknown[], parcels: unknown[], observedAreaM2: number }
        source: { sha256: string, byteLength: number }
        producer: { sha256: string, byteLength: number }
        dataset: { manifestSha256: string, manifestByteLength: number, recordingSha256: string, recordingByteLength: number }
      }
    }
    const r = p.record
    const input = readFileSync('request.json')
    assert.equal(p.version, 1)
    assert.equal(p.kind, 'farming-synthetic-collection-delivery')
    assert.equal(r.outcome.status, 'completed')
    assert.equal(r.outcome.boardNeutral, true)
    assert.equal(r.outcome.lastMissionResult.state, 'completed')
    assert.equal(r.outcome.lastMissionResult.targetM, null)
    assert(r.outcome.captures >= 1)
    assert.equal(r.layer.cells.length, 256)
    assert.equal(r.layer.parcels.length, 2)
    assert(r.layer.observedAreaM2 > 0)
    assert.equal(r.source.sha256, sha256(input))
    assert.equal(r.source.byteLength, input.length)
    assert.equal(r.synthetic, true)
    for (const flag of [
      r.ownershipVerified,
      r.geometryVerified,
      r.physicalFlightEnabled,
      r.physicalCalibrationVerified,
      r.physicalAgronomyVerified,
      r.dispatchPerformed,
      r.operationalMissionCompleted,
      r.fullSensorReplayPerformed,
    ]) assert.equal(flag, false)

    const droneBytes = readFileSync('drone')
    const producerBytes = readFileSync('nominal/attempt/producer.json')
    const producer = JSON.parse(producerBytes.toString('utf8')) as {
      implementation: { method: string }
      process: { standalone: boolean, executable: { sha256: string, byteLength: number } }
      authenticatedExecution: boolean
      loadedGraphAttested: boolean
      observationsUnchanged: boolean
      observationInterval: string
    }
    assert.equal(producer.implementation.method, 'observed-standalone-process-executable')
    assert.equal(producer.process.standalone, true)
    assert.equal(producer.process.executable.sha256, sha256(droneBytes))
    assert.equal(producer.process.executable.byteLength, droneBytes.length)
    assert.equal(producer.authenticatedExecution, false)
    assert.equal(producer.loadedGraphAttested, false)
    assert.equal(producer.observationsUnchanged, true)
    assert.equal(producer.observationInterval, 'before-collection-and-after-dataset-readback')
    assert.equal(r.producer.sha256, sha256(producerBytes))
    assert.equal(r.producer.byteLength, producerBytes.length)

    const markerBytes = readFileSync('nominal/attempt/manifest.json')
    const marker = JSON.parse(markerBytes.toString('utf8')) as { files: { path: string, byteLength: number, sha256: string }[] }
    assert.equal(p.attempt.manifestPath, 'attempt/manifest.json')
    assert.equal(p.attempt.manifestByteLength, markerBytes.length)
    assert.equal(p.attempt.manifestSha256, sha256(markerBytes))
    assert.equal(marker.files.map(f => f.path).join(','), 'request.json,producer.json,result.json,dataset-manifest.json')
    for (const f of marker.files) {
      const b = readFileSync(`nominal/attempt/${f.path}`)
      assert.equal(b.length, f.byteLength)
      assert.equal(sha256(b), f.sha256)
    }

    const datasetBytes = readFileSync('nominal/dataset/manifest.json')
    const dataset = JSON.parse(datasetBytes.toString('utf8')) as { files: { path: string, bytes: number, sha256: string }[] }
    const recording = readFileSync('nominal/dataset/recording.json')
    assert(readFileSync('nominal/attempt/dataset-manifest.json').equals(datasetBytes))
    assert.equal(r.dataset.manifestSha256, sha256(datasetBytes))
    assert.equal(r.dataset.manifestByteLength, datasetBytes.length)
    assert.equal(r.dataset.recordingSha256, sha256(recording))
    assert.equal(r.dataset.recordingByteLength, recording.length)
    assert.equal(JSON.stringify(JSON.parse(readFileSync('nominal/attempt/result.json', 'utf8'))), JSON.stringify(r))
    assert.equal(JSON.stringify(JSON.parse(readFileSync('nominal/dataset/layer.json', 'utf8'))), JSON.stringify(r.layer))
    for (const f of dataset.files) {
      const b = readFileSync(`nominal/dataset/${f.path}`)
      assert.equal(b.length, f.bytes)
      assert.equal(sha256(b), f.sha256)
    }

    const short = JSON.parse(input.toString('utf8')) as { simulation: { seconds: number } }
    short.simulation.seconds = 8
    writeFileSync('short-request.json', JSON.stringify(short))
    break
  }

  case 'farming-incomplete': {
    const p = JSON.parse(readFileSync('incomplete.json', 'utf8')) as {
      record: {
        operationalMissionCompleted: boolean
        outcome: { status: string, boardNeutral: boolean, captures: number, lastMissionResult: { state: string, targetM: unknown } }
        layer: { cells: { source: unknown, ndvi: unknown, reason: string }[], observedAreaM2: number, meanNdvi: unknown }
      }
    }
    const r = p.record
    assert.equal(r.outcome.status, 'incomplete')
    assert.equal(r.outcome.boardNeutral, true)
    assert.equal(r.outcome.captures, 0)
    assert.equal(r.outcome.lastMissionResult.state, 'running')
    assert.notEqual(r.outcome.lastMissionResult.targetM, null)
    assert.equal(r.layer.cells.length, 256)
    assert.equal(r.layer.observedAreaM2, 0)
    assert.equal(r.layer.meanNdvi, null)
    assert.equal(r.operationalMissionCompleted, false)
    assert.equal(r.layer.cells.some(c => c.source !== null || c.ndvi !== null || c.reason !== 'uncovered'), false)
    assert(existsSync('incomplete/attempt/manifest.json'), 'Missing noncompleted attempt manifest')
    break
  }

  case 'farming-digest': {
    const [file] = args
    assert(file, 'Usage: farming-digest <file.json>')
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { attempt: { manifestSha256: string } }
    process.stdout.write(`${parsed.attempt.manifestSha256}\n`)
    break
  }

  case 'farming-verify': {
    const expected = JSON.parse(readFileSync('result.json', 'utf8')) as { attempt: { manifestSha256: string }, record: unknown }
    const actual = JSON.parse(readFileSync('verified.json', 'utf8')) as {
      kind: string
      attempt: { manifestSha256: string }
      record: { outcome: { captures: number } }
      producerAuthenticated: boolean
      verifiedDatasetFiles: number
    }
    assert.equal(actual.kind, 'farming-synthetic-collection-verification')
    assert.equal(actual.attempt.manifestSha256, expected.attempt.manifestSha256)
    assert.equal(JSON.stringify(actual.record), JSON.stringify(expected.record))
    assert.equal(actual.producerAuthenticated, false)
    assert(actual.verifiedDatasetFiles >= actual.record.outcome.captures)
    break
  }

  case 'farming-verify-incomplete': {
    const p = JSON.parse(readFileSync('verified-incomplete.json', 'utf8')) as {
      record: { outcome: { status: string }, layer: { observedAreaM2: number, cells: { ndvi: unknown }[] } }
    }
    assert.equal(p.record.outcome.status, 'incomplete')
    assert.equal(p.record.layer.observedAreaM2, 0)
    assert.equal(p.record.layer.cells.some(cell => cell.ndvi !== null), false)
    break
  }

  case 'agriculture-process': {
    const result = JSON.parse(await readStdinText()) as {
      layer: { cells: unknown[], parcels: unknown[], physicalAgronomyVerified: boolean }
    }
    assert.equal(result.layer.cells.length, 256)
    assert.equal(result.layer.parcels.length, 2)
    assert.equal(result.layer.physicalAgronomyVerified, false)
    console.log('Verified full field layer through stdout pipe')
    break
  }

  case 'agriculture-observe': {
    const result = JSON.parse(await readStdinText()) as { observations: number, dataset: { directory: string } }
    assert.equal(result.observations, 1)
    const records = JSON.parse(readFileSync(join(result.dataset.directory, 'livestock-observations.json'), 'utf8')) as {
      captureId: string
      identityAuthenticated: boolean
      physicalAnimalVerified: boolean
    }[]
    assert.equal(records[0]!.captureId, 'photo-0016')
    assert.equal(records[0]!.identityAuthenticated, false)
    assert.equal(records[0]!.physicalAnimalVerified, false)
    console.log('Verified explicit declaration retention')
    break
  }

  case 'arm64-runtime': {
    const expectedVersion = args[0] ?? EXPECTED_BUN_VERSION
    assert.equal(process.platform, 'linux')
    assert.equal(process.arch, 'arm64')
    assert.equal(Bun.version, expectedVersion)
    break
  }

  case 'json-safe': {
    for (const arg of args) {
      assert(arg === '--require-physical-disabled', `Unknown json-safe option: ${arg}`)
    }
    const requirePhysicalDisabled = args.includes('--require-physical-disabled')
    verifyCliJsonOutput(await readStdinText(), { requirePhysicalDisabled })
    break
  }

  default:
    throw new Error(`Unknown verifier command: ${command ?? '(none)'}`)
}
}
