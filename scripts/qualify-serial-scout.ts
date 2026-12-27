import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { encodeFrameV2 } from '../resources/functions/drone/mavlink'
import { defaultLimits } from '../resources/functions/drone/safety'
import { runSpawnSync, waitForClose } from './lib/bounded-spawn'
import { reapProcessGroup } from './reap-process'

// The PTY and camera API are synthetic. Both processes use the installed
// executable. Only the host fixture can write to the master end of this tty.
export async function qualifySerialScout(installed: string, root: string) {
  const executable = join(installed, 'drone'), helper = join(root, 'peer'), series = join(root, 'concurrent')
  const build = runSpawnSync('cc', ['-std=c17', '-Wall', '-Wextra', '-Werror', '-o', helper, 'tests/fixtures/serial-telemetry-peer.c', '-lutil'], { timeout: 60000 })
  assert.equal(build.status, 0, build.stderr)
  const peer = spawn(helper, { stdio: ['pipe', 'pipe', 'inherit'], detached: true })
  peer.stdin.on('error', () => {})
  const finished = waitForClose(peer)
  const peerRl = createInterface({ input: peer.stdout })
  const lines = peerRl[Symbol.asyncIterator]()
  const timeout = setTimeout(() => reapProcessGroup(peer, 'SIGKILL'), 180000)
  const maxCaptureBytes = 4 * 1024 * 1024
  function createBoundedAppender(limitBytes: number, onOverflow: () => void) {
    let text = '', bytes = 0, overflowed = false
    return {
      push(chunk: Buffer | string) {
        if (overflowed) return
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
        bytes += buf.byteLength
        if (bytes > limitBytes) {
          overflowed = true
          onOverflow()
          return
        }
        text += buf.toString('utf8')
      },
      get value() { return text },
      get overflowed() { return overflowed },
    }
  }
  async function command(input: string, expected: string) {
    peer.stdin.write(input + '\n')
    assert.equal((await lines.next()).value, expected)
  }
  try {
    const device = (await lines.next()).value
    assert(device)
    assert.match(device, /^\/dev\/pts\/\d+$/)
    const receiver = spawn(executable, ['telemetry:receive', 'px4', '--serial', device, '--summary'],
      { cwd: installed, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    const ended = waitForClose(receiver)
    const receiverTimeout = setTimeout(() => reapProcessGroup(receiver, 'SIGKILL'), 180000)
    const receiverRl = createInterface({ input: receiver.stdout })
    const output = receiverRl[Symbol.asyncIterator]()
    const receiverErrors = createBoundedAppender(1024 * 1024, () => reapProcessGroup(receiver, 'SIGKILL'))
    receiver.stderr.on('data', data => receiverErrors.push(data))
    async function marker() {
      const line = await output.next()
      assert(!line.done, 'Missing receiver marker. ' + receiverErrors.value)
      return JSON.parse(line.value)
    }
    try {
      assert.deepEqual(await marker(), { kind: 'serial-open-v1', driver: 'px4' })
      let sequence = 0, packets = 0, heartbeats = 0, during = 0
      const frame = (id: number, data: Uint8Array) => encodeFrameV2(id, data, sequence++ & 255, 1, 1)
      async function send() {
        const parts = []
        if (packets % 5 === 0) {
          parts.push(frame(0, Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3)))
          const battery = Buffer.alloc(31)
          battery[30] = 85
          parts.push(frame(1, battery))
          heartbeats++
        }
        const position = Buffer.alloc(28)
        position.writeUInt32LE(100 * ++packets)
        position.writeFloatLE(-2, 12)
        parts.push(frame(32, position))
        await command('send ' + Buffer.concat(parts).toString('hex'), 'sent')
      }
      await send()
      const camera = spawn(executable, ['payloads:capture', '--driver', 'imx500', '--project', installed, '--output', series,
        '--rectify', join(root, 'lens.json'), '--series', join(installed, 'examples/survey-series.json'), '--frames', '134'],
      { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
        env: { HOME: root, DRONE_CAMERA_PYTHON: resolve('tests/fixtures/camera/still.py'), FIXTURE_CAMERA_COUNT: '1',
          FIXTURE_JPEG: join(root, 'scene.jpg'), FIXTURE_SYNC_DELAY: '1' } })
      const captured = waitForClose(camera)
      const cameraTimeout = setTimeout(() => reapProcessGroup(camera, 'SIGKILL'), 150000)
      const receiptBuf = createBoundedAppender(maxCaptureBytes, () => reapProcessGroup(camera, 'SIGKILL'))
      const failureBuf = createBoundedAppender(1024 * 1024, () => reapProcessGroup(camera, 'SIGKILL'))
      camera.stdout.on('data', data => receiptBuf.push(data))
      camera.stderr.on('data', data => failureBuf.push(data))
      try {
        while (camera.exitCode === null && camera.signalCode === null) {
          await Bun.sleep(100)
          assert.equal(receiver.exitCode, null, receiverErrors.value)
          assert.equal(receiver.signalCode, null, `Receiver terminated by signal ${receiver.signalCode}: ${receiverErrors.value}`)
          await send()
          if (existsSync(join(series, 'frame-001/manifest.json')) && !existsSync(join(series, 'frame-134/manifest.json'))) during++
        }
        assert(!receiptBuf.overflowed && !failureBuf.overflowed, 'Camera output exceeded capture limit')
        assert.equal((await captured)[0], 0, failureBuf.value)
      }
      finally {
        clearTimeout(cameraTimeout)
        reapProcessGroup(camera, 'SIGKILL')
        await captured
      }
      const capture = JSON.parse(receiptBuf.value)
      assert.equal(capture.count, 134)
      assert.equal(capture.georeferenced, false)
      assert.equal(capture.physicalFlightEnabled, false)
      assert(during >= 10)
      await Bun.sleep(150)
      await command('quiet', 'quiet')
      receiver.kill('SIGTERM')
      const telemetry = await marker()
      assert(!receiverErrors.overflowed, 'Receiver stderr exceeded capture limit')
      assert.equal((await ended)[0], 0, receiverErrors.value)
      assert.equal(receiverErrors.value, '')
      assert.equal(telemetry.reason, 'stopped')
      assert.equal(telemetry.physicalCommands, false)
      assert.equal(telemetry.positionHealthy, false)
      assert.equal(telemetry.settingsRestored, true)
      await command('restored', 'restored')
      assert.equal(telemetry.heartbeat.count, heartbeats)
      assert.equal(telemetry.sysStatus.count, heartbeats)
      assert.equal(telemetry.knownBattery.count, heartbeats)
      assert.equal(telemetry.localPositionNed.count, packets)
      for (const stream of [telemetry.heartbeat, telemetry.knownBattery, telemetry.localPositionNed]) {
        assert(stream.meanHz > 0 && stream.maxGapMs > 0 && stream.maxGapMs <= defaultLimits.maxTelemetryAgeMs)
        assert(stream.finalAgeMs <= defaultLimits.maxTelemetryAgeMs)
      }
      // Every stream remained within the window after the initial batch.
      const { startup, afterFirstFresh } = telemetry.missingMs
      assert.deepEqual(Object.values(afterFirstFresh), [0, 0, 0, 0, 0, 0, 0])
      const startupMs = Object.values<number>(startup).reduce((total, ms) => total + ms, 0)
      assert(Math.abs(startupMs - telemetry.jointFreshness.firstFreshMs) < 1e-6)
      assert(Math.abs(startupMs + telemetry.jointFreshness.freshMs - telemetry.durationMs) < 1e-6)
      const review = runSpawnSync(executable, ['mapping:plan', '--sorties', '--config', 'examples/survey-74wh.json',
        '--series', 'examples/survey-series.json', '--sitl-timing', 'docs/arducopter-sitl-crosshatch.json',
        '--bench', series, '--bench-sha256', capture.manifestSha256], { cwd: installed, timeout: 60000 })
      assert.equal(review.status, 2, review.stderr)
      const { bench } = JSON.parse(review.stdout)
      assert.equal(bench.count, bench.requiredFrames)
      assert.deepEqual(bench.concerns, ['missing-pi-health'])
      assert.equal(bench.physicalTimingVerified, false)
      return { synthetic: true, positionBatchesDuringCapture: during, telemetry, bench }
    }
    finally {
      receiverRl.close()
      clearTimeout(receiverTimeout)
      reapProcessGroup(receiver, 'SIGKILL')
      await ended
    }
  }
  finally {
    peerRl.close()
    clearTimeout(timeout)
    reapProcessGroup(peer, 'SIGKILL')
    await finished
  }
}
