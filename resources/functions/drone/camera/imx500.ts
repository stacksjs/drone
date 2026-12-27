import type { CameraFrame } from './types'
import { fileURLToPath } from 'node:url'
import { openCameraBootClock } from './boot-clock'
import { createCameraPacketReader } from './protocol'
import { resolveCameraPython } from './python'

export interface CameraSourceCallbacks {
  onFrame: (frame: CameraFrame, image: string | null) => void
  onError: (message: string) => void
}
export interface CameraSource { close: () => void, closed?: Promise<void> }

/** Hardware acquisition only. Target policy remains in tracker.ts. No shell is invoked. */
export function startImx500(callbacks: CameraSourceCallbacks): CameraSource {
  const worker = fileURLToPath(new URL('./imx500_worker.py', import.meta.url))
  const python = resolveCameraPython()
  return startCameraProcess(callbacks, [python, '-u', worker, '--parent-pid', String(process.pid)])
}

function sanitizeWorkerStderr(raw: string): string | null {
  const lines = raw.split(/\r?\n/).map(line => line.replace(/[^\x20-\x7E]/g, ' ').trim()).filter(Boolean)
  const preferred = [...lines].reverse().find(line => /IMX500 bridge:|ModuleNotFoundError|RuntimeError|ValueError|PermissionError/i.test(line)) ?? lines.at(-1)
  if (!preferred) return null
  // Remove filesystem paths before surfacing a brief diagnostic to the local operator UI.
  return preferred.replace(/\/[^\s:'"]+/g, '<path>').slice(0, 160)
}

export function startCameraProcess(callbacks: CameraSourceCallbacks, command: string[]): CameraSource {
  const clock = openCameraBootClock()
  const readPacket = createCameraPacketReader()
  function launch() {
    try {
      clock.nowNs()
      return Bun.spawn(command, { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' })
    }
    catch (error) { clock.close(); throw error }
  }
  const child = launch()
  let stopped = false, failing = false, exited = false, clockClosed = false
  let termination: ReturnType<typeof setTimeout> | undefined
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let stderrReader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let stderrTail = ''
  function closeClockOnce() {
    if (clockClosed) return
    clockClosed = true
    clock.close()
  }
  function terminate(keepStderr = false) {
    if (activeReader) { void activeReader.cancel().catch(() => {}) }
    if (!keepStderr && stderrReader) { void stderrReader.cancel().catch(() => {}) }
    if (exited) return
    try { child.kill() } catch { /* already exited */ }
    if (!termination) {
      termination = setTimeout(() => { if (!exited) { try { child.kill('SIGKILL') } catch { /* already exited */ } } }, 1000)
      termination.unref()
    }
  }
  function fail(message: string) {
    if (stopped) return
    stopped = true
    terminate()
    callbacks.onError(message)
  }
  const stderrDone = (async () => {
    const reader = child.stderr.getReader()
    stderrReader = reader
    const decoder = new TextDecoder('utf-8', { fatal: false })
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        const chunk = decoder.decode(value, { stream: true })
        process.stderr.write(chunk)
        stderrTail = (stderrTail + chunk).slice(-2048)
      }
      const tail = decoder.decode()
      if (tail) {
        process.stderr.write(tail)
        stderrTail = (stderrTail + tail).slice(-2048)
      }
    }
    catch { /* closed during shutdown */ }
    finally { stderrReader = null; reader.releaseLock() }
  })()
  const stdoutDone = (async () => {
    const reader = child.stdout.getReader()
    activeReader = reader
    const decoder = new TextDecoder('utf-8', { fatal: true })
    const packetLimit = 1000000
    let pending = ''
    try {
      while (!stopped) {
        const { value, done } = await reader.read()
        if (done || stopped) break
        let offset = 0
        while (!stopped && offset < value.byteLength) {
          const nl = value.indexOf(0x0a, offset)
          const end = nl >= 0 ? nl : value.byteLength
          const slice = value.subarray(offset, end)
          if (pending.length + slice.byteLength > packetLimit) throw new RangeError('Camera worker exceeded packet limit')
          pending += decoder.decode(slice, { stream: nl < 0 })
          if (pending.length > packetLimit) throw new RangeError('Camera worker exceeded packet limit')
          if (nl < 0) break
          const line = pending
          pending = ''
          offset = nl + 1
          if (!line) continue
          const packet: unknown = JSON.parse(line)
          // Sample the local clock first so a scheduling gap can only age a frame.
          const now = performance.now()
          const { frame, image } = readPacket(packet, now, clock.nowNs())
          callbacks.onFrame(frame, image)
        }
      }
      if (!stopped) {
        pending += decoder.decode()
        if (pending.length > 0) throw new SyntaxError('Camera worker stream ended with a truncated packet')
        await Promise.race([stderrDone, Bun.sleep(100)])
        const detail = sanitizeWorkerStderr(stderrTail)
        fail(detail
          ? `Camera worker ended (${detail}); inspect Pi diagnostics and restart explicitly`
          : 'Camera worker ended; inspect Pi diagnostics and restart explicitly')
      }
    }
    catch (error) {
      failing = true
      terminate(true)
      await Promise.race([stderrDone, Bun.sleep(100)])
      if (stderrReader) { void stderrReader.cancel().catch(() => {}) }
      const stderrDetail = sanitizeWorkerStderr(stderrTail)
      const messageDetail = error instanceof Error ? sanitizeWorkerStderr(error.message) : null
      const detail = stderrDetail && (!messageDetail || error instanceof SyntaxError) ? stderrDetail : (messageDetail ?? stderrDetail)
      fail(detail
        ? `Camera worker failed or supplied invalid/stale inference (${detail}); restart explicitly`
        : 'Camera worker failed or supplied invalid/stale inference; restart explicitly')
    }
    finally { activeReader = null; reader.releaseLock(); closeClockOnce() }
  })()
  const exitedDone = child.exited.then(async (code) => {
    exited = true
    if (termination) clearTimeout(termination)
    if (!stopped && !failing) {
      await Promise.race([stderrDone, Bun.sleep(100)])
      const detail = sanitizeWorkerStderr(stderrTail)
      fail(detail
        ? `Camera worker exited (${code}): ${detail}`
        : `Camera worker exited (${code}); inspect Pi diagnostics`)
    }
  }).catch(() => { exited = true; if (termination) clearTimeout(termination) })
  const closed = Promise.allSettled([exitedDone, stdoutDone, stderrDone]).then(() => { closeClockOnce() })
  return { close() { if (!stopped) { stopped = true; terminate() } }, closed }
}
