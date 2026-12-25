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
  let peerPort = options.sitlPort, closed = false
  let timer: ReturnType<typeof setInterval> | undefined
  const stopPolling = () => { if (timer) { clearInterval(timer); timer = undefined } }
  let session: ReturnType<typeof createAutopilotSession> | undefined
  let socket: ReturnType<typeof createSocket> | undefined
  try {
    socket = createSocket('udp4')
    session = createAutopilotSession(options, signing, {
      available: () => !closed && peerPort !== undefined,
      write(bytes) {
        try {
          socket!.send(bytes, peerPort!, '127.0.0.1', error => { if (!closed && error) { stopPolling(); session!.transportLost() } })
        }
        catch (error) { stopPolling(); session!.transportLost(); throw error }
      },
    })
    socket.on('error', () => { if (closed) return; stopPolling(); session!.transportLost() })
    socket.on('message', (bytes, remote) => {
      if (closed || session!.protocol.faulted) return
      if (remote.address !== '127.0.0.1' || (peerPort !== undefined && remote.port !== peerPort)) return
      const readAt = session!.beginRead()
      const frames = decodeDatagram(bytes, signing)
      if (signing?.fault) { stopPolling(); session!.transportLost(signing.fault); return }
      for (const frame of frames) {
        if (session!.protocol.faulted) { stopPolling(); return }
        if (peerPort === undefined && frame.id !== 0) continue
        if (session!.receive(frame, readAt) && frame.id === 0) peerPort ??= remote.port
        if (session!.protocol.faulted) { stopPolling(); return }
      }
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
    if (closed || session.protocol.faulted) { stopPolling(); return }
    session.protocol.tick()
    if (session.protocol.faulted) stopPolling()
  }, 25)
  timer.unref()
  return {
    kind: session.kind, driver: session.driver, read: session.read, protocol: session.protocol, localPort: socket.address().port,
    send: session.send, primeOffboard: session.primeOffboard,
    startTelemetryWindow: session.startTelemetryWindow, telemetryWindow: session.telemetryWindow,
    close() { if (!closed) { closed = true; stopPolling(); session.close(); signing?.close?.(); try { socket.close() } catch {} } },
  }
}
