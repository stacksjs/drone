import type { CameraFrame } from './types'
import { fileURLToPath } from 'node:url'
import { openCameraBootClock } from './boot-clock'
import { createCameraPacketReader } from './protocol'

export interface CameraSourceCallbacks {
  onFrame: (frame: CameraFrame, image: string | null) => void
  onError: (message: string) => void
}
export interface CameraSource { close: () => void }

/** Hardware acquisition only. Target policy remains in tracker.ts. No shell is invoked. */
export function startImx500(callbacks: CameraSourceCallbacks): CameraSource {
  const worker = fileURLToPath(new URL('./imx500_worker.py', import.meta.url))
  const python = process.env.DRONE_CAMERA_PYTHON ?? '/usr/bin/python3'
  return startCameraProcess(callbacks, [python, '-u', worker])
}

export function startCameraProcess(callbacks: CameraSourceCallbacks, command: string[]): CameraSource {
  const clock = openCameraBootClock()
  const readPacket = createCameraPacketReader()
  function launch() {
    try {
      clock.nowNs()
      return Bun.spawn(command, { stdout: 'pipe', stderr: 'inherit', stdin: 'ignore' })
    }
    catch (error) { clock.close(); throw error }
  }
  const child = launch()
  let stopped = false, exited = false
  let termination: ReturnType<typeof setTimeout> | undefined
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null
  function terminate() {
    clock.close()
    if (activeReader) { void activeReader.cancel().catch(() => {}) }
    if (exited) return
    child.kill()
    termination = setTimeout(() => { if (!exited) child.kill('SIGKILL') }, 1000)
    termination.unref()
  }
  function fail(message: string) {
    if (stopped) return
    stopped = true
    terminate()
    callbacks.onError(message)
  }
  void (async () => {
    const reader = child.stdout.getReader()
    activeReader = reader
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let pending = ''
    try {
      while (!stopped) {
        const { value, done } = await reader.read()
        if (done || stopped) break
        pending += decoder.decode(value, { stream: true })
        if (pending.length > 1000000) throw new RangeError('Camera worker exceeded packet limit')
        let newline
        while (!stopped && (newline = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, newline)
          pending = pending.slice(newline + 1)
          if (!line) continue
          const packet: unknown = JSON.parse(line)
          // Sample the local clock first so a scheduling gap can only age a frame.
          const now = performance.now()
          const { frame, image } = readPacket(packet, now, clock.nowNs())
          callbacks.onFrame(frame, image)
        }
      }
      if (!stopped) fail('Camera worker ended; inspect Pi diagnostics and restart explicitly')
    }
    catch {
      fail('Camera worker failed or supplied invalid/stale inference; restart explicitly')
    }
    finally { activeReader = null; reader.releaseLock() }
  })()
  void child.exited.then(code => {
    exited = true
    if (termination) clearTimeout(termination)
    if (!stopped) fail(`Camera worker exited (${code}); inspect Pi diagnostics`)
  })
  return { close() { if (!stopped) { stopped = true; terminate() } } }
}
