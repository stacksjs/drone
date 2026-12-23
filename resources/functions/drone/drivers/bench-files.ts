import type { AutopilotDriverId } from './profiles'
import { fileChecksum, fileOperations, vehicleFileLimits } from './vehicle-files'

/**
 * Scripted file server for the bench and tests, following how each pinned firmware answers. It is not
 * firmware. It holds a few named byte arrays, never touches a disk, and refuses every changing operation.
 */
export function createFileBenchServer(driver: AutopilotDriverId, contents: Map<string, Uint8Array>) {
  let open: { path: string, session: number } | null = null, last: { sequence: number, reply: Uint8Array } | null = null
  const received: { operation: number, sequence: number, offset: number }[] = []
  function listing(directory: string, offset: number) {
    const root = directory.endsWith('/') ? directory : `${directory}/`, names = new Map<string, string>()
    // PX4 also reports `.` and other unsupported entries, as skipped ones that count.
    if (driver === 'px4') names.set('.', 'S')
    for (const [path, bytes] of contents) {
      if (!path.startsWith(root)) continue
      const [name, ...below] = path.slice(root.length).split('/')
      names.set(name!, below.length ? `D${name}` : `F${name}\t${bytes.length}`)
    }
    let text = ''
    for (const entry of [...names.values()].slice(offset)) {
      const next = `${entry}${driver === 'ardupilot' ? '\0\0' : '\0'}`
      if (text.length + next.length > vehicleFileLimits.dataBytes) break
      text += next
    }
    return new TextEncoder().encode(text)
  }
  return {
    received,
    get open() { return open?.path ?? null },
    /** The reply to one FILE_TRANSFER_PROTOCOL payload. */
    answer(payload: Uint8Array): Uint8Array {
      const v = new DataView(payload.buffer, payload.byteOffset, payload.byteLength), sequence = v.getUint16(3, true), session = payload[5]!, operation = payload[6]!, size = payload[7]!, offset = v.getUint32(11, true)
      received.push({ operation, sequence, offset })
      if (last?.sequence === sequence) return last.reply
      const path = new TextDecoder().decode(payload.subarray(15, 15 + size)), file = contents.get(path)
      const reply = new Uint8Array(254), rv = new DataView(reply.buffer)
      const send = (code: number, data: Uint8Array, at = offset) => {
        reply.set([0, 245, 191]); rv.setUint16(3, (sequence + 1) & 0xFFFF, true)
        reply.set([session, code, data.length, operation], 5); rv.setUint32(11, at, true); reply.set(data, 15)
        last = { sequence, reply }
        return reply
      }
      const refuse = (code: number) => send(129, new Uint8Array([code]), 0)
      const number = (value: number) => { const bytes = new Uint8Array(4); new DataView(bytes.buffer).setUint32(0, value, true); return bytes }
      if (operation === fileOperations.reset || operation === fileOperations.terminate) { open = null; return send(128, new Uint8Array()) }
      if (operation === fileOperations.list) { const data = listing(path, offset); return data.length ? send(128, data) : refuse(6) }
      if (operation === fileOperations.checksum) return file ? send(128, number(fileChecksum(file))) : refuse(10)
      if (operation === fileOperations.open) {
        // ArduPilot refuses a second open in one session. PX4 closes the first file instead.
        if (open && driver === 'ardupilot') return refuse(1)
        if (!file) return refuse(10)
        open = { path, session }
        return send(128, number(file.length))
      }
      if (operation === fileOperations.read) {
        if (!open || open.session !== session) return refuse(driver === 'ardupilot' ? 10 : 4)
        const data = contents.get(open.path)!.subarray(offset, offset + size)
        return data.length ? send(128, data) : refuse(6)
      }
      return refuse(driver === 'ardupilot' ? 1 : 7)
    },
  }
}
