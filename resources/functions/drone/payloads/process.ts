import type { CameraPayloadAdapter, CameraPayloadDescriptor, PayloadCaptureAck, PayloadCaptureCommand, PayloadEvidence } from './types'
import { openCameraMonotonicClock } from '../camera/boot-clock'
import { parseStrictJson } from '../shared/browser-files'
import { fullStill, PayloadCaptureError, payloadLimits } from './types'
import { describeRejectedSync } from './sync-delay'
import { validateCaptureAck, validateCaptureCommand } from './capture'

interface PendingCapture {
  command: PayloadCaptureCommand
  phase: 'sync' | 'capture'
  syncSentAtMs: number
  /** Clock readings requested so far. Only a slow one is repeated, always before the trigger. */
  readings: number
  offsetMs: number
  uncertaintyMs: number
  resolve: (ack: PayloadCaptureAck) => void
  reject: (error: unknown) => void
  cleanup: () => void
}
/** Bounded local acquisition bridge. A measured round trip maps clocks without assuming process clock origins. */
export async function openCameraPayloadProcess(options: { command: readonly string[], fullResolution?: boolean, sessionId?: string, evidence: PayloadEvidence, now?: () => number }): Promise<CameraPayloadAdapter> {
  const command = [...options.command], evidence = options.evidence, now = options.now ?? (() => performance.now()), sessionId = options.sessionId ?? crypto.randomUUID()
  if (!command.length || !command.every(s => typeof s === 'string' && s.length > 0 && s.length < 4096) || !/^[\w-]{1,128}$/.test(sessionId) || !['fixture', 'hardware'].includes(evidence)) throw new PayloadCaptureError('invalid', 'Invalid camera process configuration')
  if (options.fullResolution && evidence !== 'hardware') throw new PayloadCaptureError('invalid', 'Full still requires IMX500')
  const limits = options.fullResolution ? fullStill : payloadLimits
  const host = evidence === 'hardware' ? openCameraMonotonicClock() : null
  function launch() {
    try { return Bun.spawn([...command, '--session', sessionId], { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' }) }
    catch (error) { host?.close(); throw error }
  }
  const child = launch()
  let closed = false, exited = false, hostClosed = false, descriptor: CameraPayloadDescriptor | null = null, sequence = 0
  let pending: PendingCapture | null = null
  let startupResolve: (value: CameraPayloadDescriptor) => void = () => {}, startupReject: (error: unknown) => void = () => {}
  const ready = new Promise<CameraPayloadDescriptor>((resolve, reject) => { startupResolve = resolve; startupReject = reject })
  let killTimer: ReturnType<typeof setTimeout> | undefined
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null
  const startupTimer = setTimeout(() => fail(new PayloadCaptureError('timeout', 'Camera startup timed out')), payloadLimits.startupTimeoutMs)
  function closeHostOnce() {
    if (hostClosed) return
    hostClosed = true
    host?.close()
  }
  function close() {
    if (closed) return
    closed = true; clearTimeout(startupTimer)
    const error = new PayloadCaptureError('closed', 'Camera process closed; capture outcome may be unknown')
    startupReject(error)
    if (pending) { const p = pending; pending = null; p.cleanup(); p.reject(error) }
    try { child.stdin.end() } catch { /* stdin may already be broken */ }
    if (activeReader) { void activeReader.cancel().catch(() => {}) }
    if (exited) return
    try { child.kill() } catch { /* already exited */ }
    killTimer = setTimeout(() => { if (!exited) { try { child.kill('SIGKILL') } catch { /* already exited */ } } }, 1000); killTimer.unref()
  }
  function fail(error: unknown) {
    if (closed) return
    startupReject(error)
    if (pending) { const p = pending; pending = null; p.cleanup(); p.reject(error) }
    close()
  }
  function emit(value: unknown) {
    try { child.stdin.write(`${JSON.stringify(value)}\n`); const flushed = child.stdin.flush(); if (flushed instanceof Promise) void flushed.catch(fail) }
    catch (error) { fail(error) }
  }
  function requestClock(active: PendingCapture) {
    emit({ version: 1, kind: 'sync', sessionId, bootId: descriptor!.bootId, sequence: active.command.sequence, attempt: active.readings })
  }
  function packet(data: unknown) {
    if (!data || typeof data !== 'object') throw new PayloadCaptureError('invalid', 'Invalid camera process packet')
    const p = data as Record<string, unknown>
    if (p.version !== 1 || p.sessionId !== sessionId) throw new PayloadCaptureError('invalid', 'Camera process version/session mismatch')
    if (!descriptor) {
      if (p.kind !== 'hello' || typeof p.bootId !== 'string' || !/^[\w-]{1,128}$/.test(p.bootId) || typeof p.deviceId !== 'string' || p.deviceId.length < 1 || p.deviceId.length > 256 || !Number.isInteger(p.width) || !Number.isInteger(p.height) || Number(p.width) < 1 || Number(p.height) < 1 || Number(p.width) > 4096 || Number(p.height) > 4096 || p.evidence !== evidence || (evidence === 'hardware' && p.model !== 'imx500')) throw new PayloadCaptureError('invalid', 'Invalid camera capabilities handshake')
      if (evidence === 'hardware' && (p.width !== (options.fullResolution ? fullStill.width : 640)
        || p.height !== (options.fullResolution ? fullStill.height : 480)))
        throw new PayloadCaptureError('invalid', 'Negotiated camera size differs from requested still mode')
      descriptor = { version: 1, driver: evidence === 'hardware' ? 'pi-ai-camera' : 'replay-camera', deviceId: p.deviceId, sessionId, bootId: p.bootId, evidence, width: Number(p.width), height: Number(p.height), maxImageBytes: limits.maxImageBytes, sensorTimingCalibrated: false, cameraExtrinsicsCalibrated: false, physicalFlightEnabled: false }
      clearTimeout(startupTimer); startupResolve({ ...descriptor }); return
    }
    if (!pending || p.bootId !== descriptor.bootId || p.sequence !== pending.command.sequence) throw new PayloadCaptureError('invalid', 'Unexpected or replayed camera response')
    const active = pending, received = now()
    if (p.kind === 'error') throw new PayloadCaptureError('device', 'Camera acquisition failed; inspect local worker diagnostics')
    if (active.phase === 'sync') {
      const roundTrip = received - active.syncSentAtMs
      const rejectSync = (reason: string) => new PayloadCaptureError('invalid', 'Camera sync failed before capture ' + active.command.sequence + ' (' + reason + ')')
      if (p.kind !== 'sync') throw rejectSync('unexpected packet kind')
      if (p.attempt !== active.readings) throw rejectSync('unexpected clock reading')
      if (typeof p.monotonicMs !== 'number' || !Number.isFinite(p.monotonicMs) || p.monotonicMs < 0)
        throw rejectSync('invalid worker timestamp')
      if (!Number.isFinite(roundTrip) || roundTrip < 0) throw rejectSync('invalid host interval')
      if (roundTrip / 2 > payloadLimits.clockUncertaintyMs) {
        // A busy scheduler can delay one exchange. Reading a clock triggers nothing, so it can be
        // repeated under the same limit. The capture deadline still bounds every reading together.
        if (active.readings < payloadLimits.clockReadings) {
          const sentAtMs = now()
          validateCaptureCommand(active.command, descriptor, sentAtMs)
          active.readings++; active.syncSentAtMs = sentAtMs
          requestClock(active)
          return
        }
        const detail = host ? describeRejectedSync(active.syncSentAtMs, received, p.monotonicMs, now, host) : ''
        throw rejectSync('round trip ' + roundTrip + ' ms exceeds ' + 2 * payloadLimits.clockUncertaintyMs + ' ms' + detail + ', reading ' + active.readings + ' of ' + payloadLimits.clockReadings)
      }
      validateCaptureCommand(active.command, descriptor, received)
      active.offsetMs = (received + active.syncSentAtMs) / 2 - p.monotonicMs
      active.uncertaintyMs = roundTrip / 2
      if (host) {
        // The worker shares the host monotonic epoch. Intersect the sync transit bounds with a
        // local clock bracket so asymmetric IPC cannot bias the estimate by half a round trip.
        const before = now(), sample = Number(host.nowNs()) / 1e6, after = now()
        const low = Math.max(active.syncSentAtMs - p.monotonicMs, before - sample)
        const high = Math.min(received - p.monotonicMs, after - sample)
        if (!(before >= received && after >= before && after - before <= 2 * payloadLimits.clockUncertaintyMs && low <= high))
          throw new PayloadCaptureError('invalid', 'Camera process does not match Linux monotonic clock')
        active.offsetMs = (low + high) / 2
        active.uncertaintyMs = (high - low) / 2
        validateCaptureCommand(active.command, descriptor, after)
      }
      active.phase = 'capture'
      emit({ version: 1, kind: 'capture', sessionId, bootId: descriptor.bootId, sequence: active.command.sequence, notBeforeMonotonicMs: active.command.issuedAtMs - active.offsetMs + active.uncertaintyMs, deadlineMonotonicMs: active.command.deadlineMs - active.offsetMs - active.uncertaintyMs })
      return
    }
    if (p.kind !== 'capture' || typeof p.jpeg !== 'string' || p.jpeg.length > 4 * Math.ceil(limits.maxImageBytes / 3) || !/^[A-Za-z0-9+/]+={0,2}$/.test(p.jpeg) || p.jpeg.length % 4 !== 0 || typeof p.capturedMonotonicMs !== 'number' || typeof p.acknowledgedMonotonicMs !== 'number' || typeof p.clockUncertaintyMs !== 'number' || p.clockUncertaintyMs < 0 || typeof p.exposureTimeUs !== 'number' || !Number.isInteger(p.width) || !Number.isInteger(p.height)) throw new PayloadCaptureError('invalid', 'Malformed camera capture packet')
    const capturedAtMs = p.capturedMonotonicMs + active.offsetMs
    const rawAcknowledgedAtMs = p.acknowledgedMonotonicMs + active.offsetMs
    // Asymmetric IPC jitter within the sync bracket can push estimated ACK time slightly past local receive time.
    const acknowledgedAtMs = rawAcknowledgedAtMs > received && rawAcknowledgedAtMs <= received + active.uncertaintyMs && capturedAtMs <= received
      ? received
      : rawAcknowledgedAtMs
    const ack: PayloadCaptureAck = { ...active.command, deviceId: descriptor.deviceId, evidence, capturedAtMs, acknowledgedAtMs, clockUncertaintyMs: p.clockUncertaintyMs + active.uncertaintyMs, timestampReference: evidence === 'hardware' ? 'sensor-first-row' : 'fixture', sensorTimingCalibrated: false, exposureTimeUs: p.exposureTimeUs, width: p.width as number, height: p.height as number, jpeg: Uint8Array.fromBase64(p.jpeg) }
    validateCaptureAck(ack, active.command, descriptor, received)
    pending = null
    active.cleanup()
    active.resolve(ack)
  }
  const stdoutDone = (async () => {
    const reader = child.stdout.getReader(), decoder = new TextDecoder('utf-8', { fatal: true })
    activeReader = reader
    let chunks: string[] = []
    let bufferedChars = 0
    try {
      while (!closed) {
        const part = await reader.read(); if (part.done) break
        const chunk = decoder.decode(part.value, { stream: true })
        bufferedChars += chunk.length
        if (bufferedChars > limits.packetCharacters) throw new PayloadCaptureError('invalid', 'Camera packet exceeded budget')
        chunks.push(chunk)
        if (!chunk.includes('\n')) continue
        let text = chunks.length === 1 ? chunks[0]! : chunks.join('')
        chunks = []
        let index
        while ((index = text.indexOf('\n')) >= 0) {
          const line = text.slice(0, index); text = text.slice(index + 1)
          if (!line) continue
          let parsed: unknown
          try { parsed = parseStrictJson(line) }
          catch { throw new PayloadCaptureError('invalid', 'Malformed JSON camera packet') }
          packet(parsed)
        }
        bufferedChars = text.length
        if (text.length > 0) chunks.push(text)
      }
      if (!closed) {
        const tail = decoder.decode()
        if (tail.length > 0) chunks.push(tail)
        if (chunks.length > 0) throw new PayloadCaptureError('invalid', 'Truncated camera process packet')
        fail(new PayloadCaptureError('device', 'Camera process stream ended'))
      }
    }
    catch (error) { fail(error) }
    finally { activeReader = null; reader.releaseLock(); closeHostOnce() }
  })()
  const exitedDone = child.exited.then(code => { exited = true; if (killTimer) clearTimeout(killTimer); if (!closed) fail(new PayloadCaptureError('device', `Camera process exited (${code})`)) }).catch(() => { exited = true; if (killTimer) clearTimeout(killTimer) })
  const closedPromise = Promise.allSettled([exitedDone, stdoutDone]).then(() => { closeHostOnce() })
  await ready
  return {
    describe() { return { ...descriptor! } }, close, closed: closedPromise,
    capture(c, signal) {
      if (closed) return Promise.reject(new PayloadCaptureError('closed', 'Camera process closed'))
      if (pending) return Promise.reject(new PayloadCaptureError('busy', 'Camera capture already pending'))
      try { validateCaptureCommand(c, descriptor!, now()); if (c.sequence <= sequence) throw new PayloadCaptureError('invalid', 'Replayed capture sequence') }
      catch (error) { return Promise.reject(error) }
      if (signal?.aborted) return Promise.reject(new PayloadCaptureError('cancelled', 'Capture cancelled before trigger'))
      sequence = c.sequence
      return new Promise<PayloadCaptureAck>((resolve, reject) => {
        const abort = () => fail(new PayloadCaptureError('cancelled', 'Capture cancelled; shutter outcome may be unknown'))
        const syncSentAtMs = now(), timer = setTimeout(() => fail(new PayloadCaptureError('timeout', 'Camera ACK expired; shutter outcome may be unknown')), Math.max(1, c.deadlineMs - syncSentAtMs))
        pending = { command: { ...c }, phase: 'sync', syncSentAtMs, readings: 1, offsetMs: 0, uncertaintyMs: Infinity, resolve, reject, cleanup() { clearTimeout(timer); signal?.removeEventListener('abort', abort) } }
        signal?.addEventListener('abort', abort, { once: true })
        requestClock(pending)
      })
    },
  }
}
