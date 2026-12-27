import { createSocket } from 'node:dgram'
import type { AutopilotAdapter, AutopilotSessionOptions } from './drivers/session'
import { createAutopilotSession } from './drivers/session'
import { createMavlinkSigning } from './drivers/signing'
import { decodeDatagram } from './mavlink'

export type { AutopilotAdapter } from './drivers/session'
export interface UdpOptions extends AutopilotSessionOptions {
  listenPort: number
  /** Fixed loopback destination. Never point a SITL forwarder at a physical vehicle. */
  sitlPort?: number
}

/** Local MAVProxy/mavlink-router endpoint. Physical hardware is receive-only. */
export async function createUdpAdapter(options: UdpOptions): Promise<AutopilotAdapter> {
  const portValid = (port: number): boolean => Number.isInteger(port) && port > 0 && port <= 65535
  if (!(options.listenPort === 0 || portValid(options.listenPort)) || (options.sitlPort !== undefined && !portValid(options.sitlPort))) throw new RangeError('Invalid UDP port')
  const signing = options.signing ? createMavlinkSigning(options.signing) : undefined
  let peerPort = options.sitlPort, closed = false, failed = false
  let timer: ReturnType<typeof setInterval> | undefined
  const stopPolling = () => { if (timer) { clearInterval(timer); timer = undefined } }
  let session: ReturnType<typeof createAutopilotSession> | undefined
  let socket: ReturnType<typeof createSocket> | undefined
  function halt(transportFault?: { message?: string }) {
    if (failed || closed) return
    failed = true
    stopPolling()
    if (transportFault) session?.transportLost(transportFault.message)
    signing?.close?.()
    try { socket?.close() }
    catch {}
  }
  const fail = (message?: string) => halt({ message })
  try {
    socket = createSocket('udp4')
    session = createAutopilotSession(options, signing, {
      available: () => !closed && !failed && peerPort !== undefined,
      write(bytes) {
        try {
          socket!.send(bytes, peerPort!, '127.0.0.1', error => { if (!closed && error) fail() })
        }
        catch (error) { fail(); throw error }
      },
    })
    socket.on('error', () => { if (!closed) fail() })
    socket.on('message', (bytes, remote) => {
      if (closed || failed || session!.protocol.faulted) return
      if (remote.address !== '127.0.0.1' || (peerPort !== undefined && remote.port !== peerPort)) return
      try {
        const readAt = session!.beginRead()
        const frames = decodeDatagram(bytes, signing)
        if (signing?.fault) { fail(signing.fault); return }
        for (const frame of frames) {
          if (failed || session!.protocol.faulted) { halt(); return }
          if (peerPort === undefined && frame.id !== 0) continue
          if (session!.receive(frame, readAt) && frame.id === 0) peerPort ??= remote.port
          if (session!.protocol.faulted) { halt(); return }
        }
      }
      catch { fail('UDP input decoding failed') }
    })
    await new Promise<void>((resolve, reject) => {
      socket!.once('error', reject)
      socket!.bind(options.listenPort, '127.0.0.1', () => { socket!.off('error', reject); resolve() })
    })
  }
  catch (error) {
    session?.close()
    signing?.close?.()
    try { socket?.close() }
    catch {}
    throw error
  }
  timer = setInterval(() => {
    if (closed || failed || session.protocol.faulted) { halt(); return }
    session.protocol.tick()
    if (session.protocol.faulted) halt()
  }, 25)
  timer.unref()
  return {
    kind: session.kind, driver: session.driver, read: session.read, protocol: session.protocol, localPort: socket.address().port,
    send: session.send, primeOffboard: session.primeOffboard,
    startTelemetryWindow: session.startTelemetryWindow, telemetryWindow: session.telemetryWindow,
    close() { if (!closed) { closed = true; stopPolling(); session.close(); signing?.close?.(); try { socket.close() } catch {} } },
  }
}
