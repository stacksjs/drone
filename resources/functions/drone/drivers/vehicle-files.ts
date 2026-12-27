import type { MavlinkFrame } from '../mavlink'
import type { AutopilotProtocol, DriverOperationOptions } from './protocol'
import { crc32 } from 'node:zlib'
import { messageView } from './messages'

/** One entry of a directory on the vehicle. Directories have no size. */
export interface DriverFile { name: string, kind: 'file' | 'directory', sizeBytes: number | null }
/** Part of a file. `ended` means the vehicle had no more bytes, even if it declared more. */
export interface DriverFilePart { bytes: Uint8Array, sizeBytes: number, ended: boolean }

export const vehicleFileLimits = Object.freeze({ entries: 1024, dataBytes: 239, readBytes: 65_536, fileBytes: 16 * 1024 * 1024, checksumRetryMs: 2000 })
/** Read-only operations. The write, create, rename and remove opcodes are deliberately absent. */
export const fileOperations = Object.freeze({ terminate: 1, reset: 2, list: 3, open: 4, read: 5, checksum: 14 })
const acknowledged = 128, refused = 129
const refusals: Record<number, string> = { 1: 'failed', 2: 'failed with a system error', 3: 'the request size is invalid', 4: 'the file session is not open', 5: 'no file session is free', 7: 'the operation is not supported', 9: 'the path is protected', 10: 'the path does not exist' }
export const endOfFile = 6
export const fileRefusal = (code: number) => refusals[code] ?? `error ${code}`

/** Both firmwares end a path at its length, so it must fit one packet without a terminator. */
export function filePath(path: string) {
  if (typeof path !== 'string' || !/^[/@][\x20-\x7E]*$/.test(path) || path.includes('\\') || path.length >= vehicleFileLimits.dataBytes || path.split('/').some(segment => segment === '.' || segment === '..')) throw new RangeError('Vehicle path must start with / or @, use printable ASCII and stay inside its root')
  return new TextEncoder().encode(path)
}
export interface FileRequest { sequence: number, session: number, operation: number, offset?: number, size?: number, data?: Uint8Array }
export function fileRequestPayload(request: FileRequest, system: number, component: number) {
  const bytes = new Uint8Array(254), v = new DataView(bytes.buffer), data = request.data ?? new Uint8Array()
  bytes.set([0, system, component])
  v.setUint16(3, request.sequence, true); bytes.set([request.session, request.operation, request.size ?? data.length], 5)
  v.setUint32(11, request.offset ?? 0, true); bytes.set(data, 15)
  return bytes
}
export function parseFileReply(frame: MavlinkFrame) {
  const v = messageView(frame), p = frame.payload, size = p[7]!
  if (size > vehicleFileLimits.dataBytes) throw new Error('File packet exceeds its data field')
  const code = p[6]!
  if (code === refused && size < 1) throw new Error('Malformed empty file refusal packet')
  return {
    addressed: p[1] === 245 && p[2] === 191, sequence: v.getUint16(3, true), session: p[5]!, operation: p[8]!, offset: v.getUint32(11, true),
    accepted: code === acknowledged, refusal: code === refused ? p[15]! : null, data: p.subarray(15, 15 + size),
  }
}
/**
 * A listing is a run of zero-terminated entries. Skipped entries still count towards the next offset.
 * ArduPilot ends each entry with two zeros and PX4 with one, so empty text between them is not an entry.
 * ArduPilot also lists the folder itself and its parent, which are skipped so nobody follows them.
 */
export function parseFileEntries(data: Uint8Array): { count: number, files: DriverFile[] } {
  if (data.length === 0 || data.at(-1) !== 0) throw new Error('Directory listing is cut short')
  const entries = new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, -1)).split('\0').filter(Boolean), files: DriverFile[] = []
  if (!entries.length) throw new Error('Directory listing has no entries')
  for (const entry of entries) {
    const kind = entry[0], [name = '', size, ...rest] = entry.slice(1).split('\t')
    if (kind === 'S' || entry === 'D.' || entry === 'D..') continue
    if ((kind !== 'F' && kind !== 'D') || !name || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || /[\x00-\x1F\x7F-\x9F]/.test(name) || rest.length || (kind === 'F') !== (size !== undefined) || size !== undefined && (!/^\d{1,10}$/.test(size) || Number(size) > 0xFFFFFFFF)) throw new Error('Invalid directory entry')
    files.push({ name, kind: kind === 'F' ? 'file' : 'directory', sizeBytes: size === undefined ? null : Number(size) })
  }
  return { count: entries.length, files }
}
/** The firmwares start from zero and do not invert the result, unlike the usual zlib checksum. */
export function fileChecksum(bytes: Uint8Array, previous = 0) { return ~crc32(bytes, ~previous >>> 0) >>> 0 }

/** ArduPilot and PX4 build these while they are read, so two reads can differ and no stored checksum exists. */
const generated = (path: string) => /^@(?:PARAM|SYS|MISSION|FENCE|RALLY)(?:\/|$)/i.test(path)
export interface FileCopyPoint { offset: number, sizeBytes: number, checksum: number }

/**
 * Copies one file in bounded pieces and compares it with the checksum the vehicle calculates.
 * `write` receives each piece in order with the point to continue from. Bytes are only confirmed
 * when this returns, so keep a partial copy apart from finished files.
 */
export async function downloadVehicleFile(protocol: Pick<AutopilotProtocol, 'readFile' | 'readFileChecksum'>, path: string, write: (bytes: Uint8Array, offset: number, next: FileCopyPoint) => void | Promise<void>, options: DriverOperationOptions & { from?: FileCopyPoint } = {}) {
  filePath(path)
  const { from, ...operation } = options, once = generated(path)
  if (from && (once || ![from.offset, from.sizeBytes, from.checksum].every(n => Number.isInteger(n) && n >= 0) || from.offset > from.sizeBytes || from.sizeBytes > vehicleFileLimits.fileBytes || from.checksum > 0xFFFFFFFF)) throw new RangeError('File copy must continue from a point this function reported')
  let offset = from?.offset ?? 0, sizeBytes = from?.sizeBytes ?? null, checksum = from?.checksum ?? 0
  while (sizeBytes === null || offset < sizeBytes) {
    const part = await protocol.readFile(path, offset, vehicleFileLimits.readBytes, operation)
    if (sizeBytes !== null && part.sizeBytes !== sizeBytes) throw new Error('File changed size while it was copied')
    if (!once && part.sizeBytes > vehicleFileLimits.fileBytes) throw new RangeError('File exceeds the 16 MiB copy limit')
    if (!once && offset + part.bytes.length > part.sizeBytes) throw new Error('File exceeded its declared size')
    const complete = part.ended || offset + part.bytes.length === part.sizeBytes
    if (once && !complete) throw new RangeError('Generated file does not fit in one read')
    if (!once && part.ended && offset + part.bytes.length !== part.sizeBytes) throw new Error('File ended before its declared size')
    if (!once && !part.ended && part.bytes.length === 0 && offset < part.sizeBytes) throw new Error('File read made no progress')
    sizeBytes = once ? part.bytes.length : part.sizeBytes
    checksum = fileChecksum(part.bytes, checksum)
    const next = { offset: offset + part.bytes.length, sizeBytes, checksum }
    if (part.bytes.length) await write(part.bytes, offset, next)
    offset = next.offset
  }
  if (!once && await protocol.readFileChecksum(path, operation) !== checksum) throw new Error('Copied file does not match the checksum of the vehicle')
  return { path, sizeBytes, checksum, verified: !once }
}
