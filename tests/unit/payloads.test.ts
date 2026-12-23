import { expect, test } from 'bun:test'
import { createPayloadPoseTimeline } from '../../resources/functions/drone/payloads/pose'
import { observation } from '../fixtures/authority/context'

test('capture metadata selects a nearby qualified estimator pose rather than the later ACK receipt time', () => {
  const timeline = createPayloadPoseTimeline()
  for (const at of [1000, 1020, 1040]) { const e = observation(at).estimate; e.localPosition!.positionM[0] = at / 100; timeline.record(e, at) }
  const result = timeline.associate({ capturedAtMs: 1022, clockUncertaintyMs: 1, evidence: 'fixture' }, timeline.snapshot().revision)
  expect(result.status).toBe('associated')
  expect(result.pose!.positionM[0]).toBe(10.2)
  expect(result.pose!.snapshotAtMs).toBe(1020)
  expect(result.offsetMs).toBe(-2)
  expect(result.georeferenced).toBe(false)
})

import type { CameraPayloadAdapter, PayloadBusContract, PayloadCaptureAck } from '../../resources/functions/drone/payloads/types'
import { createPayloadCaptureSession, jpegDimensions } from '../../resources/functions/drone/payloads/capture'
import { createReplayCameraPayload, payloadFixtureJpeg } from '../../resources/functions/drone/payloads/replay'
import { openCameraPayloadProcess } from '../../resources/functions/drone/payloads/process'
import { PayloadCaptureError } from '../../resources/functions/drone/payloads/types'
import { validatePayloadBus, payloadInventory } from '../../resources/functions/drone/payloads/catalog'
import { runPayloadBench, payloadJson } from '../../resources/functions/drone/payloads/bench'
import { savePayloadCapture } from '../../resources/functions/drone/payloads/artifact'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'

function rig(fault: 'none' | 'lost-ack' | 'wrong-identity' | 'stale-clock' = 'none') {
  let time = 1000, triggers = 0
  const poses = createPayloadPoseTimeline()
  poses.record(observation(time).estimate, time)
  const adapter = createReplayCameraPayload({ now: () => time, captureAt: () => 1020, fault, onTrigger() { triggers++; time = 1040; poses.record(observation(1020).estimate, 1040) } })
  return { poses, adapter, session: createPayloadCaptureSession({ adapter, poses, now: () => time }), triggers: () => triggers }
}

test('owned sensor and estimator bench associates the exposure, retains epochs and rejects each failure exactly once', async () => {
  const normal = await runPayloadBench()
  expect(normal.capture!.association.pose!.snapshotAtMs).toBe(620)
  expect(normal.capture!.association.pose!.positionMeasurementAtMs).toBe(600)
  expect(normal.capture!.sensorTimingCalibrated).toBe(false)
  expect(normal.capture!.physicalFlightEnabled).toBe(false)
  for (const scenario of ['wrong-identity', 'stale-clock', 'lost-ack', 'pose-reset'] as const) {
    const result = await runPayloadBench(scenario)
    expect(result.outcome).toBe('rejected'); expect(result.triggers).toBe(1); expect(result.capture).toBeNull()
  }
  await expect(runPayloadBench('other' as never)).rejects.toThrow('Unknown payload scenario')
}, 15000)

test('pose reference reset, evidence change, unhealthy input and duplicate time invalidate in-flight association', () => {
  for (const change of ['boot', 'reset', 'origin', 'evidence', 'health', 'duplicate'] as const) {
    const poses = createPayloadPoseTimeline(), first = observation(1000).estimate
    expect(poses.record(first, 1000)).toBe(true)
    const revision = poses.snapshot().revision, next = observation(1020).estimate
    if (change === 'boot') next.bootId = 56n
    if (change === 'reset') next.resets.position++
    if (change === 'origin') next.localPosition!.origin!.ellipsoidHeightM++
    if (change === 'evidence') next.evidence = 'handshake'
    if (change === 'health') next.health.tilt = false
    if (change === 'duplicate') next.nowMs = 1000
    poses.record(next, 1020)
    expect(poses.associate({ capturedAtMs: 1020, clockUncertaintyMs: 0, evidence: 'fixture' }, revision).status).toBe('unavailable')
  }
})

test('pose timeline copies values, bounds memory and refuses stale or unqualified component times', () => {
  const poses = createPayloadPoseTimeline(), e = observation(1000).estimate
  poses.record(e, 1000); e.localPosition!.positionM[0] = 999
  const associate = (at: number, uncertainty = 0, evidence: 'fixture' | 'hardware' = 'fixture') => poses.associate({ capturedAtMs: at, clockUncertaintyMs: uncertainty, evidence }, poses.snapshot().revision)
  expect(associate(1000).pose!.positionM[0]).toBe(0)
  associate(1000).pose!.positionM[0] = 123
  expect(associate(1000).pose!.positionM[0]).toBe(0)
  expect(associate(1040, 1).status).toBe('unavailable')
  expect(associate(1000, 0, 'hardware').status).toBe('unavailable')
  for (let t = 1020; t <= 7000; t += 20) poses.record(observation(t).estimate, t)
  expect(poses.snapshot().samples).toBe(128)
  expect(associate(1000).status).toBe('unavailable')
  const stale = observation(7020).estimate; stale.attitude!.capturedAtMs = 6900
  expect(poses.record(stale, 7020)).toBe(false)
  expect(poses.snapshot().samples).toBe(0)
  expect(poses.record(observation(7000).estimate, 6999)).toBe(false)
})

test('real pose association requires handshake evidence and still never claims georeferencing', () => {
  const poses = createPayloadPoseTimeline(), e = observation(1000).estimate
  e.evidence = 'handshake'; poses.record(e, 1000)
  const association = poses.associate({ capturedAtMs: 1000, clockUncertaintyMs: 2, evidence: 'hardware' }, poses.snapshot().revision)
  expect(association.status).toBe('associated'); expect(association.georeferenced).toBe(false)
})

test('optional pose is explicitly unavailable while requirePose retires an already triggered capture', async () => {
  const a = rig(); a.poses.clear()
  // Invalidate again while the adapter is pending, after its onTrigger records a pose.
  const original = a.adapter.capture
  a.adapter.capture = async (...args) => { const ack = await original(...args); a.poses.clear(); return ack }
  expect((await a.session.capture()).association.status).toBe('unavailable'); a.session.close()
  const b = rig(), originalB = b.adapter.capture
  b.adapter.capture = async (...args) => { const ack = await originalB(...args); b.poses.clear(); return ack }
  await expect(b.session.capture({ requirePose: true })).rejects.toThrow('no qualified pose')
  await expect(b.session.capture()).rejects.toThrow('closed')
})

test('capture admission snapshots a required pose before awaiting the camera', async () => {
  const r = rig(), original = r.adapter.capture
  r.adapter.capture = async (...args) => { const ack = await original(...args); r.poses.clear(); return ack }
  const options = { requirePose: true }, capture = r.session.capture(options)
  options.requirePose = false
  await expect(capture).rejects.toThrow('no qualified pose')
  expect(r.triggers()).toBe(1)
})

test('cancellation, close, one-pending limit and timeout never retry an ambiguous shutter', async () => {
  const a = rig('lost-ack'), controller = new AbortController(), first = a.session.capture({ signal: controller.signal })
  await expect(a.session.capture()).rejects.toThrow('Only one')
  controller.abort(); await expect(first).rejects.toThrow('cancelled')
  await expect(a.session.capture()).rejects.toThrow('closed'); expect(a.triggers()).toBe(1)
  const b = rig('lost-ack'), second = b.session.capture(); b.session.close()
  await expect(second).rejects.toThrow('closed'); expect(b.triggers()).toBe(1)
  const c = rig('lost-ack'); await expect(c.session.capture()).rejects.toThrow('timed out'); expect(c.triggers()).toBe(1)
  const d = rig(), cancelled = new AbortController(); cancelled.abort()
  await expect(d.session.capture({ signal: cancelled.signal })).rejects.toThrow('before trigger'); expect(d.triggers()).toBe(0); d.session.close()
}, 10000)

test('untrusted ACK timing, identity, image and metadata fail closed', async () => {
  const mutations: ((ack: PayloadCaptureAck) => void)[] = [
    a => { a.sequence++ }, a => { a.sessionId = 'other' }, a => { a.deviceId = 'other' }, a => { a.evidence = 'hardware' },
    a => { a.capturedAtMs = 999 }, a => { a.acknowledgedAtMs = 1041 }, a => { a.clockUncertaintyMs = 6 }, a => { a.exposureTimeUs = NaN },
    a => { a.width++ }, a => { a.jpeg = new Uint8Array(524289) }, a => { a.jpeg[0] = 0 }, a => { a.jpeg = undefined as never },
  ]
  for (const mutate of mutations) {
    const r = rig(), original = r.adapter.capture
    r.adapter.capture = async (...args) => { const ack = await original(...args); mutate(ack); return ack }
    await expect(r.session.capture()).rejects.toThrow()
    await expect(r.session.capture()).rejects.toThrow('closed'); expect(r.triggers()).toBe(1)
  }
  expect(jpegDimensions(payloadFixtureJpeg())).toEqual({ width: 8, height: 8 })
  expect(() => jpegDimensions(new Uint8Array(30))).toThrow('JPEG')
})

test('malformed capabilities are closed before issuing any trigger', () => {
  const r = rig(), descriptor = r.adapter.describe()
  const adapter: CameraPayloadAdapter = { ...r.adapter, describe: () => ({ ...descriptor, maxImageBytes: Infinity }) }
  expect(() => createPayloadCaptureSession({ adapter, poses: r.poses })).toThrow('descriptor')
  expect(r.triggers()).toBe(0)
})

const worker = resolve(import.meta.dir, '../fixtures/payloads/worker.ts')
const workerConfig = resolve(import.meta.dir, '../fixtures/process/bunfig.toml')
const peerCommand = (fault: string, ...args: string[]) => [process.execPath, '--no-env-file', `--config=${workerConfig}`, worker, fault, ...args]
const openPeer = (fault = 'none') => openCameraPayloadProcess({ command: peerCommand(fault), evidence: 'fixture' })
type ClockScenario = 'positive' | 'sync-kind' | 'sync-stamp' | 'sync-rtt' | 'sync-late' | 'future-ack' | 'combined-boundary' | 'combined-over'
// Real fragmented IPC, with authored samples at the existing public clock seam.
async function clockPeer(scenario: ClockScenario, samples: readonly number[]) {
  const directory = await mkdtemp(join(tmpdir(), 'drone-payload-clock-')), trace = join(directory, 'commands.jsonl')
  let consumed = 0
  const now = () => {
    const value = samples[consumed++]
    if (value === undefined) throw new Error('Authored payload clock exhausted')
    return value
  }
  try {
    const adapter = await openCameraPayloadProcess({ command: [process.execPath, '--no-env-file', `--config=${workerConfig}`, resolve(import.meta.dir, '../fixtures/payloads/clock-worker.ts'), scenario, trace], evidence: 'fixture', now })
    const session = createPayloadCaptureSession({ adapter, poses: createPayloadPoseTimeline(), now })
    return {
      session,
      consumed: () => consumed,
      trace: async () => (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line)),
      async close() { session.close(); await rm(directory, { recursive: true, force: true }) },
    }
  }
  catch (error) { await rm(directory, { recursive: true, force: true }); throw error }
}

test('bounded child IPC handles fragmented records and maps the child monotonic clock', async () => {
  const peer = await clockPeer('positive', [1000, 1000, 1000, 1004, 1010, 1010, 1020, 1020, 1020, 1024, 1030, 1030]), session = peer.session
  try {
    const capture = await session.capture()
    expect(capture.camera.evidence).toBe('fixture')
    expect(capture.capturedAtMs).toBeGreaterThanOrEqual(capture.command.issuedAtMs)
    expect(capture.receivedAtMs).toBeGreaterThan(capture.capturedAtMs)
    expect(capture.byteLength).toBe(137)
    expect(capture.association.status).toBe('unavailable')
    const again = await session.capture(); expect(again.command.sequence).toBe(2)
    expect([capture.capturedAtMs, again.capturedAtMs]).toEqual([1006, 1026])
    expect([capture.clockUncertaintyMs, again.clockUncertaintyMs]).toEqual([2.5, 2.5])
    expect(await peer.trace()).toEqual([{ kind: 'sync', sequence: 1 }, { kind: 'capture', sequence: 1 }, { kind: 'sync', sequence: 2 }, { kind: 'capture', sequence: 2 }])
    expect(peer.consumed()).toBe(12)
  }
  finally { await peer.close() }
}, 60000)

for (const [scenario, received, reason] of [
  ['sync-kind', 1002, 'unexpected packet kind'],
  ['sync-stamp', 1002, 'invalid worker timestamp'],
  ['sync-rtt', 999, 'invalid host interval'],
] as const) {
  test('controlled child IPC stops before capture on ' + reason, async () => {
    const peer = await clockPeer(scenario, [1000, 1000, 1000, received])
    try {
      const error = await peer.session.capture().then(() => null, error => error as unknown)
      expect(error).toBeInstanceOf(PayloadCaptureError)
      expect(error).toMatchObject({ code: 'invalid', message: 'Camera sync failed before capture 1 (' + reason + ')' })
      await expect(peer.session.capture()).rejects.toThrow('closed')
      expect(await peer.trace()).toEqual([{ kind: 'sync', sequence: 1 }])
      expect(peer.consumed()).toBe(4)
    }
    finally { await peer.close() }
  }, 60000)
}

test('a slow clock reading is repeated before the trigger under the same limit', async () => {
  // The first reading takes 12 ms. The second takes 4 ms and gives the mapping the worker checks.
  const peer = await clockPeer('positive', [1000, 1000, 984, 996, 1000, 1004, 1010, 1010])
  try {
    const capture = await peer.session.capture()
    expect(capture.capturedAtMs).toBe(1006)
    expect(capture.clockUncertaintyMs).toBe(2.5)
    expect(await peer.trace()).toEqual([{ kind: 'sync', sequence: 1 }, { kind: 'sync', sequence: 1, attempt: 2 }, { kind: 'capture', sequence: 1 }])
  }
  finally { await peer.close() }
}, 60000)

test('four slow readings stop before capture, and an answer to an earlier reading is refused', async () => {
  const slow = await clockPeer('sync-rtt', [1000, 1000, 1000, 1012, 1013, 1025, 1026, 1038, 1039, 1052])
  try {
    await expect(slow.session.capture()).rejects.toMatchObject({ code: 'invalid', message: 'Camera sync failed before capture 1 (round trip 13 ms exceeds 10 ms, reading 4 of 4)' })
    await expect(slow.session.capture()).rejects.toThrow('closed')
    expect(await slow.trace()).toEqual([1, 2, 3, 4].map(attempt => ({ kind: 'sync', sequence: 1, ...(attempt > 1 ? { attempt } : {}) })))
  }
  finally { await slow.close() }
  const late = await clockPeer('sync-late', [1000, 1000, 1000, 1012, 1013, 1014])
  try {
    await expect(late.session.capture()).rejects.toMatchObject({ message: 'Camera sync failed before capture 1 (unexpected clock reading)' })
    expect(await late.trace()).toEqual([{ kind: 'sync', sequence: 1 }, { kind: 'sync', sequence: 1, attempt: 2 }])
  }
  finally { await late.close() }
}, 60000)

test('a real worker that is slow once still captures', async () => {
  const session = createPayloadCaptureSession({ adapter: await openPeer('slow-first-sync'), poses: createPayloadPoseTimeline() })
  try { expect((await session.capture()).clockUncertaintyMs).toBeLessThanOrEqual(5) }
  finally { session.close() }
}, 60000)

test('controlled child IPC rejects a mapped future ACK and retires after one capture request', async () => {
  const peer = await clockPeer('future-ack', [1000, 1000, 1000, 1004, 1010])
  try {
    const error = await peer.session.capture().then(() => null, error => error as unknown)
    expect(error).toBeInstanceOf(PayloadCaptureError)
    expect(error).toMatchObject({ code: 'invalid', message: 'Capture ACK identity, time or capabilities invalid' })
    await expect(peer.session.capture()).rejects.toThrow('closed')
    expect(await peer.trace()).toEqual([{ kind: 'sync', sequence: 1 }, { kind: 'capture', sequence: 1 }])
    expect(peer.consumed()).toBe(5)
  }
  finally { await peer.close() }
}, 60000)

test('controlled child IPC accepts exactly five milliseconds combined uncertainty and rejects above it', async () => {
  const boundary = await clockPeer('combined-boundary', [1000, 1000, 1000, 1008, 1010, 1010])
  try {
    const capture = await boundary.session.capture()
    expect(capture.clockUncertaintyMs).toBe(5)
    expect(capture.capturedAtMs).toBe(1006)
    expect(capture.byteLength).toBe(137)
    expect(await boundary.trace()).toEqual([{ kind: 'sync', sequence: 1 }, { kind: 'capture', sequence: 1 }])
    expect(boundary.consumed()).toBe(6)
  }
  finally { await boundary.close() }
  const over = await clockPeer('combined-over', [1000, 1000, 1000, 1008, 1010])
  try {
    const error = await over.session.capture().then(() => null, error => error as unknown)
    expect(error).toBeInstanceOf(PayloadCaptureError)
    expect(error).toMatchObject({ code: 'invalid', message: 'Capture ACK identity, time or capabilities invalid' })
    await expect(over.session.capture()).rejects.toThrow('closed')
    expect(await over.trace()).toEqual([{ kind: 'sync', sequence: 1 }, { kind: 'capture', sequence: 1 }])
    expect(over.consumed()).toBe(5)
  }
  finally { await over.close() }
}, 60000)

test('child disconnection, stale clocks and wrong-boot ACKs retire the process', async () => {
  for (const fault of ['exit', 'stale', 'wrong-boot', 'slow-sync']) {
    const adapter = await openPeer(fault), session = createPayloadCaptureSession({ adapter, poses: createPayloadPoseTimeline() })
    try { await expect(session.capture()).rejects.toThrow(); await expect(session.capture()).rejects.toThrow('closed') }
    finally { session.close() }
  }
  await expect(openPeer('oversize')).rejects.toThrow('budget')
}, 60000)

test('closing a child with a pending exposure rejects without waiting for its ACK', async () => {
  const adapter = await openPeer('lost-ack'), session = createPayloadCaptureSession({ adapter, poses: createPayloadPoseTimeline() })
  const capture = session.capture(); session.close()
  await expect(capture).rejects.toThrow('closed')
}, 60000)

test('bus contracts enforce finite single-request budgets and disabled-load actuator settings', () => {
  const common = { timeoutMs: 100, maxTransferBytes: 64, maxQueueDepth: 1 as const }
  const contracts: PayloadBusContract[] = [
    { ...common, kind: 'csi', model: 'IMX500', connector: 'CAM/DISP0' },
    { ...common, kind: 'spi', controller: 0, chipSelect: 0, mode: 0, clockHz: 1000000 },
    { ...common, kind: 'i2c', controller: 1, address7bit: 64, clockHz: 400000 },
    { ...common, kind: 'uart', device: '/dev/ttyAMA0', baud: 115200 },
    ...(['can', 'dronecan', 'cyphal'] as const).map(kind => ({ ...common, kind, interface: 'can0', bitrate: 1000000, nodeId: 1 })),
    { ...common, kind: 'gpio', chip: 0, line: 12, inactiveLevel: 0 },
    { ...common, kind: 'pwm', frequencyHz: 50, minPulseUs: 1000, maxPulseUs: 2000, neutralPulseUs: 1500 },
    { ...common, kind: 'dshot', rateKbps: 300, neutralCommand: 0 },
    { ...common, kind: 'power-monitor', transport: 'i2c', maxVoltageV: 60, maxCurrentA: 100, calibrationId: 'bench-v1' },
  ]
  for (const c of contracts) { expect(() => validatePayloadBus(c)).not.toThrow(); expect(() => validatePayloadBus({ ...c, timeoutMs: Infinity })).toThrow(); expect(() => validatePayloadBus({ ...c, maxQueueDepth: 2 } as never)).toThrow() }
  expect(() => validatePayloadBus({ ...common, kind: 'pwm', frequencyHz: 1000, minPulseUs: 1000, maxPulseUs: 2000, neutralPulseUs: 500 })).toThrow()
  expect(() => validatePayloadBus({ ...common, kind: 'i2c', controller: 1, address7bit: 0, clockHz: 400000 })).toThrow()
  expect(payloadInventory.filter(c => c.implementation !== 'deferred').map(c => c.family)).toEqual(['pi-ai-camera'])
})

test('artifact pairs preserve the hash and exact boot ID and never overwrite a directory', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'drone-payload-'))
  try {
    const capture = (await runPayloadBench()).capture!, target = join(directory, 'new-capture')
    const files = await savePayloadCapture(capture, target), manifest = JSON.parse(await readFile(files.manifest, 'utf8'))
    expect(manifest.jpeg).toBeUndefined(); expect(manifest.association.pose.bootId).toBe('55'); expect(manifest.sha256).toBe(capture.sha256)
    expect(new Uint8Array(await readFile(files.image))).toEqual(capture.jpeg)
    await expect(savePayloadCapture(capture, target)).rejects.toThrow('EEXIST')
    await expect(savePayloadCapture({ ...capture, sha256: 'wrong' }, join(directory, 'invalid'))).rejects.toThrow('disagree')
    expect(payloadJson({ bootId: 18446744073709551615n })).toContain('18446744073709551615')
  }
  finally { await rm(directory, { recursive: true, force: true }) }
})

import { command as cliCommand } from '@stacksjs/testing'
test('native Stacks payload commands discover the adapter bench and export acknowledged artifacts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'drone-payload-cli-'))
  try {
    const result = await cliCommand(['payloads:bench']).withTimeout(60000)
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout).capture.association.pose.snapshotAtMs).toBe(620)
    const exported = await cliCommand(['payloads:capture', '--output', join(directory, 'capture')]).withTimeout(60000)
    expect(exported.exitCode).toBe(0)
    expect(JSON.parse(await readFile(join(directory, 'capture/capture.json'), 'utf8')).camera.evidence).toBe('fixture')
    expect((await cliCommand(['payloads:capture', '--pi-health', '--output', join(directory, 'invalid')]).withTimeout(60000)).exitCode).toBe(1)
    expect((await cliCommand(['payloads:capture', '--driver', 'other', '--output', join(directory, 'invalid')]).withTimeout(60000)).exitCode).toBe(1)
    expect((await cliCommand(['payloads:bench', '--scenario', 'other']).withTimeout(60000)).exitCode).toBe(1)
  }
  finally { await rm(directory, { recursive: true, force: true }) }
}, 240000)


test('camera startup silence expires and an ignored SIGTERM is escalated after cancelling an active capture', async () => {
  await expect(openPeer('no-hello')).rejects.toThrow('startup timed out')
  const directory = await mkdtemp(join(tmpdir(), 'drone-payload-kill-')), marker = join(directory, 'phase.json')
  // Clock qualification has its own real-clock test; isolate cancellation and escalation here.
  const now = () => 1000
  const adapter = await openCameraPayloadProcess({ command: peerCommand('ignore-term', marker), evidence: 'fixture', now })
  const session = createPayloadCaptureSession({ adapter, poses: createPayloadPoseTimeline(), now }), controller = new AbortController()
  try {
    const capture = session.capture({ signal: controller.signal }).then(() => null, error => error as Error)
    const until = performance.now() + 1500
    while (!await Bun.file(marker).exists() && performance.now() < until) await Bun.sleep(5)
    if (!await Bun.file(marker).exists()) throw new Error(`Capture phase was not reached: ${(await capture)?.message}`)
    const phase = JSON.parse(await readFile(marker, 'utf8')) as { pid: number, phase: string }
    expect(phase.phase).toBe('capture')
    controller.abort()
    expect((await capture)?.message).toContain('cancelled')
    const alive = () => { try { process.kill(phase.pid, 0); return true } catch { return false } }
    const killUntil = performance.now() + 3000
    while (alive() && performance.now() < killUntil) await Bun.sleep(10)
    expect(alive()).toBe(false)
  }
  finally { session.close(); await rm(directory, { recursive: true, force: true }) }
}, 60000)

test('a generated two-second capture deadline is accepted across a floating-point exponent boundary', async () => {
  const now = () => 48.00063504046358
  const adapter = createReplayCameraPayload({ now, captureAt: now })
  const session = createPayloadCaptureSession({ adapter, poses: createPayloadPoseTimeline(), now })
  try { expect((await session.capture()).command.deadlineMs).toBe(2048.0006350404637) }
  finally { session.close() }
})

import { prepareStillCorrection } from '../../resources/functions/drone/payloads/rectify'
import { exampleVisionCalibration, exampleVisionValidation } from '../../resources/functions/drone/vision/fixtures'
import { createCalibratedCamera } from '../../resources/functions/drone/camera/calibrated'

test('ideal pixel centres map to independent Brown5 measurements and unsupported corners stay outside', () => {
  const calibration = exampleVisionCalibration(), heldOut = exampleVisionValidation()
  const lens = createCalibratedCamera(calibration, heldOut)
  for (const sample of heldOut) {
    const [, x, y] = sample.bodyPointM
    const point = lens.sourcePixel(320 + 400 * x / sample.opticalDepthM, 240 + 400 * y / sample.opticalDepthM)!
    expect(point[0]).toBeCloseTo(sample.pixel[0], 8)
    expect(point[1]).toBeCloseTo(sample.pixel[1], 8)
  }
  expect(lens.sourcePixel(0.5, 0.5)).toBeNull()
  expect(lens.sourcePixel(320, 240)).toEqual([320, 240])
  expect(() => lens.sourcePixel(NaN, 240)).toThrow()
  calibration.output = { width: 160, height: 120, crop: [120, 100, 400, 280] }
  for (const sample of heldOut) sample.pixel = [(sample.pixel[0] - 120) / 2.5, (sample.pixel[1] - 100) * 120 / 280]
  const cropped = createCalibratedCamera(calibration, heldOut)
  expect(cropped.sourcePixel(16, 120 / 14)![0]).toBeCloseTo((158.4 - 120) / 2.5, 8)
})

test('physical correction checks lens evidence, mode, observations and device before the shutter', () => {
  const calibration = exampleVisionCalibration(), heldOut = exampleVisionValidation()
  const prepare = () => prepareStillCorrection(JSON.stringify({ calibration, heldOut }))
  expect(prepare).toThrow()
  calibration.evidence = 'declared-bench'
  expect(prepare).toThrow()
  calibration.modeId = 'imx500-rgb888-640x480-15'
  const correction = prepare()
  const device = { ...rig().session.describe(), deviceId: calibration.cameraId, width: 640, height: 480 }
  expect(() => correction.check(device)).toThrow()
  const hardware = { ...device, driver: 'pi-ai-camera' as const, evidence: 'hardware' as const }
  correction.check(hardware)
  expect(() => correction.check({ ...hardware, deviceId: 'another-camera' })).toThrow()
  expect(() => correction.check({ ...hardware, height: 479 })).toThrow()
  heldOut[0]!.bodyPointM[0] += 1
  expect(prepare).toThrow()
})

import { piReading, piSeriesMonitor } from '../../resources/functions/drone/agriculture/pi-health'
import { compareBenchSeries } from '../../resources/functions/drone/mapping/bench-series'
import { createSurveyCampaign } from '../../resources/functions/drone/mapping/planner'
import { captureStillSeries } from '../../resources/functions/drone/payloads/series'
import { readdir, writeFile } from 'node:fs/promises'
import { pestHash } from '../../resources/functions/drone/agriculture/pests'

test('series rejects excessive counts and occupied paths before triggering and leaves no index on a later failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'still-series-'))
  const storage = { profile: 'imx500-series-v1', perSeriesMiB: 9, maxCycleMs: 3000 }
  const calibration = { ...exampleVisionCalibration(), modeId: 'imx500-rgb888-640x480-15', evidence: 'declared-bench' }
  const correction = prepareStillCorrection(JSON.stringify({ calibration, heldOut: exampleVisionValidation() }))
  let triggers = 0, closes = 0
  const jpeg = new Uint8Array(await readFile('tests/fixtures/camera/green.jpg'))
  const descriptor = { ...rig().session.describe(), width: 640, height: 480, deviceId: calibration.cameraId,
    evidence: 'hardware' as const, driver: 'pi-ai-camera' as const }
  function open(failSecond: boolean) {
    const adapter: CameraPayloadAdapter = {
      describe: () => descriptor,
      close: () => { closes++ },
      async capture(command) {
        triggers++
        if (command.sequence === 2 && failSecond) throw new Error('Worker detached')
        return { ...command, ...descriptor, capturedAtMs: performance.now(), acknowledgedAtMs: performance.now(),
          clockUncertaintyMs: command.sequence, timestampReference: 'sensor-first-row', jpeg, exposureTimeUs: 750 }
      },
    }
    return createPayloadCaptureSession({ adapter, poses: createPayloadPoseTimeline() })
  }
  try {
    const target = join(root, 'run')
    await expect(captureStillSeries(open(false), correction, target, storage, 3)).rejects.toThrow('capacity')
    await expect(captureStillSeries(open(false), correction, root, storage, 2)).rejects.toThrow()
    expect(triggers).toBe(0)
    await expect(captureStillSeries(open(true), correction, target, storage, 2)).rejects.toThrow('Worker detached')
    expect(await readdir(target)).toEqual(['frame-001'])
    expect(await readFile(join(target, 'frame-001/capture.jpg'))).toEqual(Buffer.from(jpeg))
    expect(triggers).toBe(2)
    expect(closes).toBe(3)
    const stalled = join(root, 'stalled')
    const slow = { ...correction, async render(capture: Parameters<typeof correction.render>[0]) {
      await Bun.sleep(120)
      return correction.render(capture)
    } }
    await expect(captureStillSeries(open(false), slow, stalled, { ...storage, maxCycleMs: 100 }, 2)).rejects.toThrow('timing')
    expect(await readdir(stalled)).toEqual(['frame-001'])
    expect(triggers).toBe(3)
    expect(closes).toBe(4)

    function instrument(masks: string[]) {
      return piSeriesMonitor('Raspberry Pi 5 Model B Rev 1.0', () => ({
        ...piReading('throttled=0x' + masks.shift(), "temp=51.0'C", 'EXT5V_V volt(24)=5.02V'),
        memory: { totalKiB: 900000, availableKiB: 200000 + masks.length, swapTotalKiB: 0, swapFreeKiB: 0, cmaTotalKiB: null, cmaFreeKiB: null },
      }), () => performance.now())
    }
    for (const mask of ['1', '80000000', 'bad-status']) {
      const before = triggers
      const failed = join(root, 'failed-' + mask)
      await expect(captureStillSeries(open(false), correction, failed, storage, 2, instrument(['0', mask]))).rejects.toThrow()
      expect(triggers).toBe(before + 1)
      expect(await readdir(failed)).toEqual(['frame-001'])
    }
    const before = triggers
    await expect(captureStillSeries(open(false), correction, join(root, 'blocked'), storage, 2, instrument(['4']))).rejects.toThrow('checkpoint 0')
    expect(triggers).toBe(before)
    const completed = await captureStillSeries(open(false), correction, join(root, 'review'), storage, 2, instrument(['0', '10000', '10000']))
    expect(completed.piHealth?.reviewRequired).toBe(true)
    expect(completed.piHealth?.samples.map(sample => sample.sequence)).toEqual([0, 1, 2])
    expect(JSON.parse(await readFile(completed.manifest, 'utf8')).piHealth).toEqual(completed.piHealth)
    const config = JSON.parse(await readFile('examples/survey-74wh.json', 'utf8'))
    const budget = JSON.parse(await readFile('examples/survey-series.json', 'utf8'))
    const campaign = createSurveyCampaign(config, budget)
    const directory = join(root, 'review')
    const bench = await compareBenchSeries(campaign, directory, completed.manifestSha256)
    expect(bench.concerns).toEqual(['short-series', 'firmware-warning'])
    const longestFlightMs = Math.max(...campaign.flights.map(f => f.estimatedSeconds)) * 1000
    // Two frames with 1 and 2 ms uncertainty. The upper gap and lower span differ by 6 ms.
    const span = Math.max(0, completed.maxExposureGapMs - 6)
    expect(bench.duration.exposureSpanLowerBoundMs).toBeCloseTo(span, 6)
    expect(bench.duration.longestFlightMs).toBe(longestFlightMs)
    expect(bench.duration.shortfallMs).toBeCloseTo(longestFlightMs - span, 6)
    expect(bench.duration.enduranceVerified).toBe(false)
    expect(bench.maxExposureUs).toBe(750)
    expect(bench.maxExposureGapMs).toBe(completed.maxExposureGapMs)
    expect(bench.maxRequestIntervalMs).toBeGreaterThan(0)
    expect(bench.physicalTimingVerified).toBe(false)
    expect(bench.requiredFrames).toBe(Math.max(...campaign.flights.map(f => f.estimatedPhotos)))
    const shorter = createSurveyCampaign({ ...config, exposureTimeUs: 700 }, budget)
    expect((await compareBenchSeries(shorter, directory, completed.manifestSha256)).concerns).toContain('long-exposure')
    await expect(compareBenchSeries(campaign, directory, '0'.repeat(64))).rejects.toThrow()
    const index = JSON.parse(await readFile(completed.manifest, 'utf8'))
    expect(bench.memorySummary).toEqual({ lowestAvailableKiB: 200000, lowestAvailableIndex: 2, highestSwapUsedKiB: 0, lowestCmaFreeKiB: null })
    const legacy = structuredClone(index)
    legacy.piHealth.kind = 'pi5-series-snapshots-v1'
    delete legacy.piHealth.memorySummary
    for (const sample of legacy.piHealth.samples) delete sample.memory
    const oldText = JSON.stringify(legacy)
    await writeFile(completed.manifest, oldText)
    expect((await compareBenchSeries(campaign, directory, pestHash(oldText))).memorySummary).toBeNull()
    const impossible = structuredClone(index)
    impossible.piHealth.samples[0].memory.availableKiB = 900001
    for (const changed of [impossible, { ...index, piHealth: { ...index.piHealth, memorySummary: null } },
      { ...index, piHealth: { ...index.piHealth, samples: legacy.piHealth.samples } },
      { ...index, maxCycleMs: 0 }, { ...index, frames: index.frames.toReversed() },
      { ...index, piHealth: { ...index.piHealth, reviewRequired: false } },
      { ...index, frames: [index.frames[0], { ...index.frames[1], gapMs: 0 }] }]) {
      const text = JSON.stringify(changed) + '\n'
      await writeFile(completed.manifest, text)
      await expect(compareBenchSeries(campaign, directory, pestHash(text))).rejects.toThrow()
    }
    await writeFile(completed.manifest, JSON.stringify(index) + '\n')
    await writeFile(join(directory, 'frame-002/image.png'), 'changed')
    await expect(compareBenchSeries(campaign, directory, completed.manifestSha256)).rejects.toThrow()
    const tiny = join(root, 'tiny.json')
    await writeFile(tiny, JSON.stringify({ ...config, crosshatch: false, boundary: [[-2, -1], [2, -1], [2, 1], [-2, 1]] }))
    const clear = await captureStillSeries(open(false), correction, join(root, 'clear'), storage, 2, instrument(['0', '0', '0']))
    const args = ['mapping:plan', '--sorties', '--series', 'examples/survey-series.json', '--config', tiny, '--bench', join(root, 'clear')]
    const reviewed = await cliCommand([...args, '--bench-sha256', clear.manifestSha256]).withTimeout(60000)
    expect(reviewed.exitCode).toBe(0)
    expect(JSON.parse(reviewed.stdout).bench).toMatchObject({ concerns: [], requiredFrames: 2, physicalTimingVerified: false })
    expect(JSON.parse(reviewed.stdout).bench.duration.shortfallMs).toBeGreaterThan(0)
    expect((await cliCommand(args).withTimeout(60000)).exitCode).toBe(1)
    const delayed = instrument(['0', '0', '0'])
    const sample = delayed.sample
    delayed.sample = sequence => {
      if (sequence === 1) Bun.sleepSync(110)
      sample(sequence)
    }
    await expect(captureStillSeries(open(false), correction, join(root, 'slow-probe'), { ...storage, maxCycleMs: 100 }, 2, delayed)).rejects.toThrow('timing')
    expect(triggers).toBe(before + 5)
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

import { fullStillFixture } from '../../scripts/qualify-full-still'
import { fullStill, imageBudget } from '../../resources/functions/drone/payloads/types'

test('the full still requires a separate measured lens, full crop and matching device', () => {
  const input = fullStillFixture()
  const text = JSON.stringify(input)
  expect(() => prepareStillCorrection(text)).toThrow()
  const correction = prepareStillCorrection(text, true)
  const descriptor = { ...rig().session.describe(), driver: 'pi-ai-camera' as const, evidence: 'hardware' as const,
    deviceId: input.calibration.cameraId, width: fullStill.width, height: fullStill.height, maxImageBytes: fullStill.maxImageBytes }
  correction.check(descriptor)
  expect(imageBudget(descriptor)).toBe(8388608)
  for (const change of [{ width: 640, height: 480 }, { evidence: 'fixture' as const }, { driver: 'replay-camera' as const }]) {
    expect(imageBudget({ ...descriptor, ...change })).toBe(524288)
    expect(() => correction.check({ ...descriptor, ...change })).toThrow()
  }
  const wrong = fullStillFixture()
  wrong.calibration.modeId = 'imx500-rgb888-640x480-15'
  expect(() => prepareStillCorrection(JSON.stringify(wrong), true)).toThrow()
  input.calibration.output.crop[2] = 4055
  expect(() => prepareStillCorrection(JSON.stringify(input), true)).toThrow()
})

test('the full image transport allowance cannot be applied to a replay process', async () => {
  await expect(openCameraPayloadProcess({ command: peerCommand('none'), evidence: 'fixture', fullResolution: true }))
    .rejects.toThrow('Full still requires IMX500')
})

import { createImageData, decode, encode } from 'ts-images'
import { fullStillLens } from '../../resources/functions/drone/mapping/full-still'

test('a visit reuses calibration geometry only for identical lens files and never across readers', () => {
  const lens = fullStillLens(), calibration = fullStillFixture()
  const first = JSON.stringify(calibration)
  const model = lens(first)
  expect(lens(first)).toBe(model)
  expect(fullStillLens()(first)).not.toBe(model)
  calibration.calibration.intrinsics.fx += 1
  const second = JSON.stringify(calibration)
  const replacement = lens(second)
  expect(replacement).not.toBe(model)
  expect(lens(second)).toBe(replacement)
  expect(lens(first)).not.toBe(model)
  calibration.calibration.intrinsics.fx = -1
  expect(() => lens(JSON.stringify(calibration))).toThrow()
})

test('repeated corrections match direct Brown5 projection including masked pixels on two different scenes', async () => {
  const calibration = { ...exampleVisionCalibration(), modeId: 'imx500-rgb888-640x480-15', evidence: 'declared-bench' as const }
  const heldOut = exampleVisionValidation()
  const correction = prepareStillCorrection(JSON.stringify({ calibration, heldOut }))
  const camera = createCalibratedCamera(calibration, heldOut)
  const template = await rig().session.capture()
  const device = { ...template.camera, width: 640, height: 480, deviceId: calibration.cameraId,
    evidence: 'hardware' as const, driver: 'pi-ai-camera' as const }
  const hashes = new Set<string>()
  for (const phase of [0, 128]) {
    const pattern = createImageData(640, 480, { hasAlpha: true, bitDepth: 8 })
    for (let i = 0; i < 640 * 480; i++) {
      pattern.data[4 * i] = (i % 640 + phase) % 256
      pattern.data[4 * i + 1] = (Math.floor(i / 640) + phase) % 256
      pattern.data[4 * i + 2] = 52 + phase
      pattern.data[4 * i + 3] = 255
    }
    const jpeg = Uint8Array.from(await encode(pattern, 'jpeg'))
    const source = await decode(jpeg)
    const output = await correction.render({ ...template, camera: device, jpeg, sha256: pestHash(jpeg), byteLength: jpeg.length })
    const expected = createImageData(640, 480, { hasAlpha: true, bitDepth: 8 })
    let masked = 0
    for (let y = 0; y < 480; y++) for (let x = 0; x < 640; x++) {
      const point = camera.sourcePixel(x + .5, y + .5)
      const target = (640 * y + x) * 4
      if (!point || point[0] >= 640 || point[1] >= 480) {
        expected.data[target + 3] = 0
        masked++
      }
      else {
        const start = (Math.floor(point[1]) * 640 + Math.floor(point[0])) * 4
        expected.data.set(source.data.subarray(start, start + 4), target)
      }
    }
    expect(masked).toBeGreaterThan(0)
    expect(output.manifest.masked).toBe(masked)
    expect(output.manifest.imageSha256).toBe(pestHash(await encode(expected, 'png')))
    hashes.add(output.manifest.imageSha256)
    output.raster.data.fill(0)
  }
  expect(hashes.size).toBe(2)
}, 30000)
