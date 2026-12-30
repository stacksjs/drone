import type { Socket } from 'node:net'
import { createConnection } from 'node:net'
import type { AutopilotAdapter, AutopilotSessionOptions } from './drivers/session'
import type { OutputExpiry } from './drivers/output-deadlines'
import { createOutputDeadlines } from './drivers/output-deadlines'
import { createAutopilotSession } from './drivers/session'
import { createMavlinkSigning } from './drivers/signing'
import { createMavlinkStreamDecoder } from './mavlink'

export interface TcpOptions extends AutopilotSessionOptions { port: number }
export interface TcpTransportSnapshot {
  readonly state: 'connected' | 'failed' | 'closed'
  readonly backpressured: boolean
  /** Accepted bytes whose local write callbacks have not settled, not remote receipt. */
  readonly pendingCallbackBytes: number
  readonly runtimeWritableBytes: number
  readonly blockedSinceMs: number | null
  readonly lastWriteProgressAtMs: number | null
  /** The retained output deadline decision, with both deadlines it compared. */
  readonly expiry: OutputExpiry | null
}
export interface TcpAdapter extends AutopilotAdapter {
  transportSnapshot(): TcpTransportSnapshot
}

/** One explicit loopback connection. Reconnect by creating a new adapter and reconciling state. */
export async function createTcpAdapter(options: TcpOptions): Promise<TcpAdapter> {
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) throw new RangeError('Invalid TCP port')
  const now = options.now ?? (() => performance.now())
  const signing = options.signing ? createMavlinkSigning(options.signing) : undefined
  const decoder = createMavlinkStreamDecoder(signing)
  let socket: Socket | undefined, connected = false, closed = false, failed = false, matchedHeartbeat = false
  let timer: ReturnType<typeof setInterval> | undefined
  let heartbeatDeadline = Infinity
  const output = createOutputDeadlines(now)
  const session = createAutopilotSession(options, signing, {
    available: () => connected && !closed && !failed,
    write(bytes) {
      const { backpressured, pendingCallbackBytes } = output.snapshot()
      if (expireIo() || !socket || !connected || closed || failed || backpressured || Math.max(socket.writableLength, pendingCallbackBytes) + bytes.length > 16_384) {
        fail('TCP output unavailable or backpressured; remote outcome is uncertain'); throw new Error('TCP output unavailable or backpressured; remote outcome is uncertain')
      }
      output.accepted(bytes.length)
      // Bound outstanding write callbacks as well as the runtime's writableLength.
      // false means accepted by the stream. Never resend these bytes on drain.
      let settled = false
      const settleOnce = (progress: boolean) => {
        if (settled) return
        settled = true
        output.settled(bytes.length, progress)
      }
      try {
        const ok = socket.write(bytes, error => {
          const expired = expireIo()
          settleOnce(!expired && !error)
          if (expired) return
          if (error) fail('TCP write failed; remote outcome is uncertain')
        })
        if (!ok && !settled && !failed && !closed) output.blocked()
      }
      catch (error) {
        settleOnce(false)
        fail('TCP write failed; remote outcome is uncertain')
        throw error
      }
    },
  })
  function stopPolling() { if (timer) { clearInterval(timer); timer = undefined } }
  function halt(transportFault?: { message?: string }) {
    if (failed || closed) return
    failed = true
    connected = false
    stopPolling()
    decoder.reset()
    // Also after a protocol fault, so no reader keeps the last telemetry. The first fault stays the reported one.
    session.transportLost(transportFault?.message ?? 'TCP connection closed')
    signing?.close?.()
    socket?.destroy()
  }
  function fail(message = 'TCP connection closed') { halt({ message }) }
  function expireIo() {
    if (closed || failed) return true
    if (!matchedHeartbeat && connected && now() >= heartbeatDeadline) { fail('TCP matching heartbeat deadline expired'); return true }
    const expiry = output.check()
    if (!expiry) return false
    fail(`TCP ${expiry.cause === 'drain' ? 'output drain' : 'write progress'} deadline expired; remote outcome is uncertain`)
    return true
  }
  const connectionDeadline = now() + 2000
  // Observe stream pressure before the independent 16 KiB outstanding-callback cap.
  const connectionOptions = { host: '127.0.0.1', port: options.port, writableHighWaterMark: 4096 }
  const transport = createConnection(connectionOptions)
  socket = transport
  transport.setNoDelay(true)
  transport.on('error', () => fail('TCP socket error'))
  transport.on('end', () => fail())
  transport.on('close', () => fail())
  transport.on('drain', () => { if (!expireIo()) output.drained() })
  transport.on('data', bytes => {
    if (expireIo()) return
    if (typeof bytes === 'string') { fail('TCP byte stream unexpectedly decoded as text'); return }
    const readAt = session.beginRead()
    try {
      for (let offset = 0; offset < bytes.length; offset += 65_536) {
        const frames = decoder.push(bytes.subarray(offset, offset + 65_536))
        if (signing?.fault) { fail(signing.fault); return }
        for (const frame of frames) {
          if (!matchedHeartbeat && frame.id !== 0) continue
          const admitted = session.receive(frame, readAt)
          if (session.protocol.faulted) { halt(); return }
          if (!admitted) continue
          if (frame.id === 0) matchedHeartbeat = true
        }
      }
    }
    catch { fail('TCP input decoding failed') }
  })
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(expired, Math.max(0, connectionDeadline - now()))
      timeout.unref()
      function expired() { finish(new Error('TCP connection deadline expired')); fail('TCP connection deadline expired') }
      function finish(error?: Error) {
        clearTimeout(timeout); transport.off('connect', ready); transport.off('error', rejected); transport.off('close', disconnected)
        if (error) reject(error); else resolve()
      }
      const ready = () => {
        const receivedAt = now()
        if (receivedAt >= connectionDeadline) { expired(); return }
        heartbeatDeadline = receivedAt + 2000
        connected = true; finish()
      }
      const rejected = (error: Error) => finish(error)
      const disconnected = () => finish(new Error('TCP connection closed before ready'))
      transport.once('connect', ready); transport.once('error', rejected); transport.once('close', disconnected)
    })
    if (failed || transport.destroyed || !connected) throw new Error('TCP connection unavailable')
  }
  catch (error) { session.close(); signing?.close?.(); transport.destroy(); throw error }
  timer = setInterval(() => {
    if (expireIo()) return
    session.protocol.tick()
    if (session.protocol.faulted) halt()
  }, 25)
  timer.unref()
  return {
    kind: session.kind, driver: session.driver, read: session.read, protocol: session.protocol, localPort: transport.localPort!,
    send: session.send, primeOffboard: session.primeOffboard,
    startTelemetryWindow: session.startTelemetryWindow, telemetryWindow: session.telemetryWindow,
    transportSnapshot() {
      return { state: closed ? 'closed' : failed ? 'failed' : 'connected', runtimeWritableBytes: transport.writableLength, ...output.snapshot() }
    },
    close() { if (!closed) { closed = true; connected = false; stopPolling(); decoder.reset(); session.close(); signing?.close?.(); transport.destroy() } },
  }
}
