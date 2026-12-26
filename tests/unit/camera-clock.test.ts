import { expect, test } from 'bun:test'
import { openCameraBootClock } from '../../resources/functions/drone/camera/boot-clock'
import { startCameraProcess } from '../../resources/functions/drone/camera/imx500'
import { createCameraSession } from '../../resources/functions/drone/camera/session'
import { createCameraPacketReader } from '../../resources/functions/drone/camera/protocol'
import type { CameraFrame } from '../../resources/functions/drone/camera/types'

const boot = 19000000000000001n
function packet(sequence: number, inferenceCounter: number, sensorBootNs = boot - 100000000n) {
  return { version: 2, sensorBootNs: String(sensorBootNs), inferenceCounter, sequence, detections: [] }
}

test('camera freshness retains the nanosecond boundary across long uptimes', () => {
  const read = createCameraPacketReader
  expect(read()(packet(1, 22, boot - 500000000n), 600, boot).frame.capturedAtMs).toBe(100)
  for (const ns of [boot - 500000001n, boot + 1n]) expect(() => read()(packet(1, 22, ns), 600, boot)).toThrow()
  for (const patch of [{ sensorBootNs: Number(boot) }, { sensorBootNs: '01' }, { inferenceCounter: 256 }, { inferenceCounter: -1 }, { sequence: 2 }])
    expect(() => read()({ ...packet(1, 22), ...patch }, 600, boot)).toThrow()
})

test('worker sequence, original sensor timestamp and modulo inference progress are independent', () => {
  for (const [sequence, counter, ns] of [[1, 0, boot], [2, 255, boot], [2, 254, boot], [2, 127, boot], [2, 0, boot - 100000000n]] as const) {
    const read = createCameraPacketReader()
    read(packet(1, 255), 600, boot)
    expect(() => read(packet(sequence, counter, ns), 610, boot)).toThrow()
  }
  const read = createCameraPacketReader()
  read(packet(1, 255), 600, boot)
  expect(read(packet(2, 0, boot), 610, boot).frame.sequence).toBe(2)
})

test.skipIf(process.platform !== 'linux')('Linux boot clock and real Python acquisition pipe reject replay and drop delayed encoding', async () => {
  const clock = openCameraBootClock()
  expect(clock.nowNs()).toBeGreaterThan(0n)
  clock.close()
  expect(() => clock.nowNs()).toThrow()
  for (const mode of ['normal', 'slow', 'slow-once', 'normal']) {
    const frames: CameraFrame[] = []
    const terminal = Promise.withResolvers<string>()
    const source = startCameraProcess({
      onFrame(frame) { frames.push(frame) },
      onError(message) { terminal.resolve(message) },
    }, ['/usr/bin/python3', '-u', 'tests/fixtures/camera/inference.py', mode])
    const timer = setTimeout(() => terminal.reject(new Error('Camera test expired')), 5000)
    try {
      // A late frame is dropped without stopping the camera, and its inference never returns with a newer time.
      expect(await terminal.promise).toContain(mode === 'normal' ? 'invalid/stale inference' : 'Out of late frames')
      expect(frames.map(f => [f.sequence, f.detections.length])).toEqual(mode === 'slow' ? [] : mode === 'slow-once' ? [[1, 1]] : [[1, 1], [2, 0], [3, 1]])
      for (const frame of frames) {
        expect(frame.receivedAtMs - frame.capturedAtMs).toBeGreaterThanOrEqual(20)
        expect(frame.receivedAtMs - frame.capturedAtMs).toBeLessThanOrEqual(500)
      }
    }
    finally { clearTimeout(timer); source.close() }
  }
}, 20000)

test.skipIf(process.platform !== 'linux')('worker regression retires the preview and observation until an explicit restart', async () => {
  const states: string[] = []
  const errors: string[] = []
  let done = Promise.withResolvers<void>()
  const session = createCameraSession({
    liveSource(callbacks) {
      return startCameraProcess({
        onFrame(frame, image) {
          callbacks.onFrame(frame, image)
          const view = session.snapshot()
          if (view.image === null) errors.push('Preview missing')
          if (frame.sequence === 1)
            session.select(view.tracking.candidates[0]!.id, frame.sequence, view.sessionId!)
          states.push(session.snapshot().tracking.state)
        },
        onError(message) {
          callbacks.onError(message)
          errors.push(message)
          done.resolve()
        },
      }, ['/usr/bin/python3', '-u', 'tests/fixtures/camera/inference.py', 'normal'])
    },
  })
  let previous: string | null = null
  for (let attempt = 0; attempt < 2; attempt++) {
    done = Promise.withResolvers<void>()
    const timer = setTimeout(() => done.reject(new Error('Session did not report worker failure')), 5000)
    try {
      const start = session.start('imx500')
      expect(start.sessionId).not.toBe(previous)
      previous = start.sessionId
      expect(start.tracking.selected).toBeNull()
      await done.promise
      expect(session.snapshot()).toMatchObject({
        status: 'error', image: null, physicalFlightEnabled: false,
        tracking: { state: 'lost', confirmed: false, observation: null, association: null, candidates: [] },
      })
      expect(() => session.select('3:0', 3, start.sessionId!)).toThrow()
      expect(() => session.start('imx500')).toThrow()
    }
    finally { clearTimeout(timer); session.stop() }
  }
  expect(states).toEqual(['tracking', 'lost', 'lost', 'tracking', 'lost', 'lost'])
  expect(errors).toHaveLength(2)
}, 15000)

test.skipIf(process.platform !== 'linux')('a live but stalled worker loses its lock before abrupt process exit', async () => {
  const first = Promise.withResolvers<void>(), ended = Promise.withResolvers<void>()
  const session = createCameraSession({
    liveSource(callbacks) {
      return startCameraProcess({
        onFrame(frame, image) {
          callbacks.onFrame(frame, image)
          first.resolve()
        },
        onError(message) {
          callbacks.onError(message)
          ended.resolve()
        },
      }, ['/usr/bin/python3', '-u', 'tests/fixtures/camera/inference.py', 'stall'])
    },
  })
  try {
    const start = session.start('imx500')
    await Promise.race([first.promise, ended.promise])
    expect(session.select('1:0', 1, start.sessionId!).tracking.state).toBe('tracking')
    await Bun.sleep(550)
    expect(session.snapshot()).toMatchObject({
      status: 'running', image: null, tracking: { state: 'lost', candidates: [], confirmed: false, observation: null },
    })
    await ended.promise
    expect(session.snapshot()).toMatchObject({ status: 'error', image: null, tracking: { state: 'lost', observation: null } })
  }
  finally { session.stop() }
}, 10000)

test.skipIf(process.platform !== 'linux')('IMX500 refuses the wrong model or an unconfirmed crop before any preview', async () => {
  const { runBoundedProcess } = await import('../helpers/spawn-isolated')
  for (const mode of ['wrong-label', 'wrong-size', 'crop-missing', 'crop-rejected', 'crop-offset']) {
    const result = await runBoundedProcess('/usr/bin/python3', ['-u', 'tests/fixtures/camera/inference.py', mode], { timeoutMs: 3000 })
    const error = result.stderr
    expect(result.timedOut).toBe(false)
    expect(result.stdout.length).toBe(0)
    expect(result.code).toBe(1)
    if (mode.startsWith('crop-')) {
      expect(error).toContain('stopped before capture\ncamera closed')
      expect(error).toContain('IMX500 inference crop')
    }
    else {
      expect(error).toContain('Unsupported network output contract')
      expect(error).not.toContain('camera closed')
    }
  }
}, 20000)
