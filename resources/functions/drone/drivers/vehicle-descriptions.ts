import type { MavlinkFrame } from '../mavlink'
import type { AutopilotProtocol, DriverOperationOptions } from './protocol'
import { messageView } from './messages'
import { downloadVehicleFile, fileChecksum, filePath } from './vehicle-files'
import { unpackXz } from './xz'

/** Where a vehicle keeps the index of files that describe it, and the checksum of that index unpacked. */
export interface ComponentMetadataSource { uri: string, checksum: number }
export type MetadataProtocol = Pick<AutopilotProtocol, 'readComponentMetadata' | 'readFile' | 'readFileChecksum'>
const indexBytes = 65_536

/** COMPONENT_METADATA */
export function parseComponentMetadata(frame: MavlinkFrame): ComponentMetadataSource {
  const v = messageView(frame), text = frame.payload.subarray(8, 108), stop = text.indexOf(0), uri = new TextDecoder('utf-8', { fatal: true }).decode(stop < 0 ? text : text.subarray(0, stop))
  if (!uri) throw new Error('Vehicle offered no description of itself')
  return { uri, checksum: v.getUint32(4, true) }
}
/** Turns a vehicle file address into a path. A web address is refused: it is not on the vehicle. */
export function vehicleMetadataPath(uri: unknown): string {
  const match = typeof uri === 'string' ? /^mftp:\/\/(\[;comp=\d+\])?\/?([^/].*)$/.exec(uri) : null
  if (!match) throw new Error('Description is not stored on the vehicle')
  if (match[1]) throw new Error('Description is stored on another component')
  const path = match[2]!.startsWith('@') ? match[2]! : `/${match[2]}`
  filePath(path)
  return path
}

export const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
export function readVersionedJson(bytes: Uint8Array, version: number): Record<string, unknown> {
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  if (!isObject(value) || value.version !== version) throw new Error('Description has an unsupported version')
  return value
}

async function download(protocol: MetadataProtocol, path: string, maximumBytes: number, options: DriverOperationOptions) {
  const parts: Uint8Array[] = []
  const copy = await downloadVehicleFile(protocol, path, (bytes, _offset, next) => {
    if (Math.max(next.offset, next.sizeBytes) > maximumBytes) throw new RangeError('Description exceeds its size limit')
    parts.push(bytes)
  }, options)
  return { bytes: new Uint8Array(Buffer.concat(parts)), checksum: copy.checksum }
}
const unpack = (path: string, bytes: Uint8Array, maximumBytes: number) => {
  if (path.endsWith('.xz')) return unpackXz(bytes, maximumBytes)
  if (bytes.length > maximumBytes) throw new RangeError('Description exceeds its size limit')
  return bytes
}

/**
 * Finds one file through the vehicle's own index and returns it unpacked. Both have to match their
 * checksums. Nothing is fetched from the internet, even when the vehicle suggests it.
 */
export async function readDescriptionFile(protocol: MetadataProtocol, kind: number, limits: { packedBytes: number, unpackedBytes: number }, options: DriverOperationOptions = {}) {
  const source = await protocol.readComponentMetadata(options), indexPath = vehicleMetadataPath(source.uri)
  const index = unpack(indexPath, (await download(protocol, indexPath, indexBytes, options)).bytes, indexBytes)
  if (fileChecksum(index) !== source.checksum) throw new Error('Vehicle index does not match the checksum it announced')
  const entries = readVersionedJson(index, 1).metadataTypes, entry = Array.isArray(entries) ? (entries as unknown[]).filter((item): item is Record<string, unknown> => isObject(item) && item.type === kind) : []
  if (entry.length !== 1) throw new Error('Vehicle index does not list this description once')
  const path = vehicleMetadataPath(entry[0]!.uri), file = await download(protocol, path, limits.packedBytes, options)
  if (entry[0]!.fileCrc !== file.checksum) throw new Error('Description does not match the checksum in the index')
  return { path, checksum: file.checksum, bytes: unpack(path, file.bytes, limits.unpackedBytes) }
}
