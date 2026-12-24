import { createHash } from 'node:crypto'
import type { Socket } from 'node:net'
import { createServer } from 'node:net'
import { createMavlinkStreamDecoder, encodeFrameV2 } from '../../../resources/functions/drone/mavlink'
import vectors from './wire.json'

const minute = 6_000_000n
interface Saved { key: Uint8Array, timestamp: bigint }

/**
 * The receiving rules of MAVLink's C library (`mavlink_signature_check`), written separately from the
 * driver. The time never follows a clock here, which is how both pinned firmwares behave without GPS.
 */
export function createFirmwareSigning(saved: Saved | null) {
  let timestamp = saved?.timestamp ?? 0n, key = saved?.key ?? null
  const streams = new Map<string, bigint>(), refused: string[] = []
  const digest = (bytes: Uint8Array) => createHash('sha256').update(key!).update(bytes).digest().subarray(0, 6)
  return {
    refused,
    get timestamp() { return timestamp },
    get signed() { return key !== null },
    setup(next: Saved) { key = next.key; timestamp = next.timestamp },
    sign(packet: Uint8Array) {
      const signed = new Uint8Array(packet.length + 13), view = new DataView(signed.buffer)
      signed.set(packet); signed[packet.length] = 1
      view.setUint32(packet.length + 1, Number(timestamp & 0xFFFFFFFFn), true)
      view.setUint16(packet.length + 5, Number(timestamp >> 32n), true)
      timestamp++
      signed.set(digest(signed.subarray(0, -6)), signed.length - 6)
      return signed
    },
    verify(packet: Uint8Array) {
      const refuse = (reason: string) => { refused.push(reason); return false }
      if (!key) return true
      if (packet[2] !== 1) return refuse('unsigned')
      if (!digest(packet.subarray(0, -6)).equals(packet.subarray(-6))) return refuse('signature')
      const view = new DataView(packet.buffer, packet.byteOffset), at = packet.length - 13
      const time = BigInt(view.getUint32(at + 1, true)) | (BigInt(view.getUint16(at + 5, true)) << 32n)
      const stream = `${packet[5]}:${packet[6]}:${packet[at]}`, previous = streams.get(stream)
      if (previous === undefined ? time + minute < timestamp : time <= previous) return refuse(previous === undefined ? 'old' : 'replay')
      streams.set(stream, time)
      if (time > timestamp) timestamp = time
      return true
    },
  }
}

/** A loopback autopilot whose signing survives `restart()` the way each firmware saves it. */
export async function createSigningFirmware(driver: 'ardupilot' | 'px4', initial: Saved | null = null) {
  let saved = initial, socket: Socket | null = null, sequence = 0, parameterWrites = 0
  let state = createFirmwareSigning(saved)
  // Only the saved values survive. ArduPilot saves its time while running and adds a minute at each start.
  function restart() {
    if (saved && driver === 'ardupilot') {
      if (state.timestamp > saved.timestamp) saved = { key: saved.key, timestamp: state.timestamp }
      state = createFirmwareSigning({ key: saved.key, timestamp: saved.timestamp + minute })
    }
    else state = createFirmwareSigning(saved)
    socket?.destroy()
  }
  const send = (id: number, payload: Uint8Array) => {
    if (socket && !socket.destroyed) socket.write(encodeFrameV2(id, payload, sequence++ % 256, 1, 1, state.signed ? state : undefined))
  }
  const beat = () => send(0, Uint8Array.of(0, 0, 0, 0, 2, driver === 'px4' ? 12 : 3, 0, 4, 3))
  const server = createServer(connection => {
    socket = connection
    let decoder = createMavlinkStreamDecoder(state.signed ? state : undefined)
    connection.on('error', () => {})
    connection.on('data', data => {
      for (const frame of decoder.push(typeof data === 'string' ? Buffer.from(data) : data)) {
        const view = new DataView(frame.payload.buffer, frame.payload.byteOffset)
        if (frame.id === 256) {
          saved = { key: frame.payload.slice(10, 42), timestamp: view.getBigUint64(0, true) }
          state.setup({ key: saved.key, timestamp: saved.timestamp + (driver === 'ardupilot' ? minute : 0n) })
          decoder = createMavlinkStreamDecoder(state)
        }
        if (frame.id === 23) parameterWrites++
        if (frame.id !== 76) continue
        const command = view.getUint16(28, true), ack = new Uint8Array(10)
        new DataView(ack.buffer).setUint16(0, command, true); ack.set([245, 191], 8)
        send(77, ack)
        if (command !== 512) continue
        const version = new Uint8Array(78)
        version.set(Uint8Array.fromHex(vectors.packets.version).subarray(10, -2))
        send(148, version)
      }
    })
    beat()
  })
  const timer = setInterval(beat, 200)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing peer port')
  return {
    port: address.port, restart,
    get refused() { return state.refused },
    get signed() { return state.signed },
    get timestamp() { return state.timestamp },
    get parameterWrites() { return parameterWrites },
    async close() { clearInterval(timer); socket?.destroy(); await new Promise<void>(resolve => server.close(() => resolve())) },
  }
}
