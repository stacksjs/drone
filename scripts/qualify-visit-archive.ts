import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { runSpawnSync as spawnSync, waitForClose } from './lib/bounded-spawn'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reapProcessGroup } from './reap-process'
import { createImageData, encode } from 'ts-images'
import { pestHash } from '../resources/functions/drone/agriculture/pests'
import { verifyFullStill } from '../resources/functions/drone/mapping/full-still'
import { payloadJson } from '../resources/functions/drone/payloads/bench'
import { createPayloadCaptureSession } from '../resources/functions/drone/payloads/capture'
import { createPayloadPoseTimeline } from '../resources/functions/drone/payloads/pose'
import { prepareStillCorrection } from '../resources/functions/drone/payloads/rectify'
import { fullStillFixture } from './qualify-full-still'

// One synthetic scene, independent camera session IDs. Reusing encoded
// pixels tests indexing and storage, never capture timing or scene diversity.
export async function makeVisit(root: string, count: number, prefix = 'scene', shade = 255,
  scene?: { correction: ReturnType<typeof prepareStillCorrection>, paint: (pixels: Uint8Array) => void }) {
  const lens = JSON.stringify(fullStillFixture())
  const correction = scene?.correction ?? prepareStillCorrection(lens, true)
  assert.equal(correction.text, lens)
  const image = createImageData(4056, 3040, { hasAlpha: true, bitDepth: 8 })
  image.data.fill(shade)
  for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255
  if (scene) {
    assert(image.data instanceof Uint8Array || image.data instanceof Uint8ClampedArray)
    scene.paint(new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength))
  }
  const jpeg = await encode(image, 'jpeg')
  Bun.gc(true)
  const session = createPayloadCaptureSession({ poses: createPayloadPoseTimeline(), now: () => 1, adapter: {
    describe: () => ({ version: 1, driver: 'pi-ai-camera', evidence: 'hardware', deviceId: 'fixture-0', sessionId: 'scene',
      bootId: 'test', width: 4056, height: 3040, maxImageBytes: 8388608, sensorTimingCalibrated: false,
      cameraExtrinsicsCalibrated: false, physicalFlightEnabled: false }),
    capture: async command => ({ ...command, deviceId: 'fixture-0', evidence: 'hardware', capturedAtMs: 1,
      acknowledgedAtMs: 1, clockUncertaintyMs: 0, timestampReference: 'sensor-first-row', sensorTimingCalibrated: false,
      exposureTimeUs: 500, width: 4056, height: 3040, jpeg }),
    close() {},
  } })
  const capture = await session.capture()
  session.close()
  const { manifest, png } = await correction.render(capture)
  const frames = []
  for (let i = 0; i < count; i++) {
    const directory = 'photo-' + i, dir = join(root, directory), sessionId = prefix + '-' + i
    mkdirSync(join(dir, 'corrected'), { recursive: true })
    const requestId = sessionId + ':1'
    const raw = payloadJson({ ...capture, requestId, camera: { ...capture.camera, sessionId }, command: { ...capture.command, sessionId } }) + '\n'
    const text = JSON.stringify({ ...manifest, requestId, captureSha256: pestHash(raw) }) + '\n'
    writeFileSync(join(dir, 'capture.json'), raw)
    writeFileSync(join(dir, 'corrected/manifest.json'), text)
    for (const [name, bytes] of [['capture.jpg', jpeg], ['corrected/image.png', png], ['corrected/calibration.json', lens]] as const) {
      if (i) linkSync(join(root, 'photo-0', name), join(dir, name))
      else writeFileSync(join(dir, name), bytes)
    }
    frames.push({ directory, manifestSha256: pestHash(text) })
  }
  const text = JSON.stringify({ profile: 'imx500-visit-v1', frames })
  const path = join(root, 'plan.json')
  writeFileSync(path, text)
  return { path, digest: pestHash(text), frames }
}

if (import.meta.main) {
  const root = mkdtempSync(join(tmpdir(), 'qualify-visit-'))
  try {
    const source = join(root, 'source'), output = join(root, 'archive'), partial = join(root, 'partial')
    const { path, digest, frames } = await makeVisit(source, 560)
    Bun.gc(true)
    const args = ['mapping:archive-visit', path, digest]
    const child = spawn(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', ...args, partial], { stdio: 'ignore', detached: true })
    const closed = waitForClose(child)
    try {
      const waitDeadline = performance.now() + 60_000
      while (!existsSync(join(partial, 'photo-0/capture.jpg')) && child.exitCode === null && !child.signalCode) {
        if (performance.now() > waitDeadline) {
          throw new Error('Timed out waiting for partial archive write')
        }
        await Bun.sleep(5)
      }
      if (child.exitCode === null && !child.signalCode) assert(reapProcessGroup(child, 'SIGKILL'))
    }
    finally {
      reapProcessGroup(child, 'SIGKILL')
      await closed
    }
    assert(existsSync(join(partial, 'photo-0/capture.jpg')))
    assert(!existsSync(join(partial, 'manifest.json')))
    const start = performance.now()
    const job = spawnSync('./buddy', [...args, output], { encoding: 'utf8', timeout: 120_000 })
    assert.equal(job.status, 0, job.stderr)
    const archived = JSON.parse(job.stdout.trim().split('\n').find(line => line.startsWith('{'))!)
    const copied = performance.now()
    assert.equal(archived.count, 560)
    rmSync(source, { recursive: true })
    const verify = ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', 'mapping:verify-visit', output, archived.manifestSha256]
    const replay = spawnSync(process.execPath, verify, { encoding: 'utf8', timeout: 120_000 })
    assert.equal(replay.status, 0, replay.stderr)
    const checked = performance.now()
    assert.equal(JSON.parse(replay.stdout).sourceBytes, archived.sourceBytes)
    const last = frames.at(-1)!
    assert.equal((await verifyFullStill(output, last)).metadata.requestId, 'scene-559:1')
    const final = join(output, last.directory, 'corrected/image.png')
    const bytes = readFileSync(final)
    bytes[100] = bytes[100]! ^ 1
    writeFileSync(final, bytes)
    assert.equal(spawnSync(process.execPath, verify, { timeout: 120_000 }).status, 1)
    console.log({ count: archived.count, sourceBytes: archived.sourceBytes, jpegBytes: archived.jpegBytes,
      pngBytes: archived.pngBytes, archiveMs: copied - start, verifyMs: checked - copied, interrupted: true, alteredRejected: true })
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}
