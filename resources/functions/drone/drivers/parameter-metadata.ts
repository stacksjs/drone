import type { MavlinkFrame } from '../mavlink'
import type { DriverParameter, ParameterType } from './messages'
import type { AutopilotProtocol, DriverOperationOptions } from './protocol'
import { messageView } from './messages'
import { downloadVehicleFile, fileChecksum, filePath } from './vehicle-files'
import { unpackXz } from './xz'

/** Where a vehicle keeps the index of files that describe it, and the checksum of that index unpacked. */
export interface ComponentMetadataSource { uri: string, checksum: number }
/** What the vehicle itself says about one of its settings. Absent limits were not declared. */
export interface ParameterDescription {
  id: string
  type: ParameterType
  default: number
  minimum: number | null
  maximum: number | null
  units: string | null
  summary: string | null
  group: string | null
  rebootRequired: boolean
  readOnly: boolean
  /** Changes by itself, so a stored copy says little. */
  volatile: boolean
  /** Named values. With limits as well, other values inside them can still be valid. */
  values: { value: number, description: string }[]
  /** Named bits, for settings that combine switches. */
  bits: { index: number, description: string }[]
}
export interface ParameterCatalog { path: string, checksum: number, parameters: ReadonlyMap<string, ParameterDescription> }

export const parameterCatalogLimits = Object.freeze({ indexBytes: 65_536, packedBytes: 1024 * 1024, unpackedBytes: 16 * 1024 * 1024, parameters: 8192, choices: 256 })
const types: Record<string, ParameterType> = { Uint8: 1, Int8: 2, Uint16: 3, Int16: 4, Uint32: 5, Int32: 6, Float: 9 }
const parameterFile = 1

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
  const path = `/${match[2]}`
  filePath(path)
  return path
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
function readJson(bytes: Uint8Array): Record<string, unknown> {
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  if (!isObject(value) || value.version !== 1) throw new Error('Description has an unsupported version')
  return value
}

export function parseParameterCatalog(bytes: Uint8Array): Map<string, ParameterDescription> {
  const list = readJson(bytes).parameters, result = new Map<string, ParameterDescription>()
  if (!Array.isArray(list) || !list.length || list.length > parameterCatalogLimits.parameters) throw new Error('Description has an invalid parameter list')
  for (const item of list as unknown[]) {
    const bad = (what: string): never => { throw new Error(`Invalid description of ${isObject(item) && typeof item.name === 'string' ? item.name.slice(0, 32) : 'a parameter'}: ${what}`) }
    if (!isObject(item) || typeof item.name !== 'string' || !/^[\x21-\x7E]{1,16}$/.test(item.name)) return bad('name')
    if (result.has(item.name)) bad('listed twice')
    const type = typeof item.type === 'string' && Object.hasOwn(types, item.type) ? types[item.type]! : bad('type')
    const number = (key: string) => item[key] === undefined ? null : typeof item[key] === 'number' && Number.isFinite(item[key]) && (type === 9 || Number.isInteger(item[key])) ? item[key] as number : bad(key)
    const text = (key: string) => item[key] === undefined ? null : typeof item[key] === 'string' ? (item[key] as string).slice(0, 500) : bad(key)
    const flag = (key: string) => item[key] === undefined ? false : typeof item[key] === 'boolean' ? item[key] as boolean : bad(key)
    const choices = (key: 'values' | 'bitmask', field: 'value' | 'index') => {
      const entries = item[key] ?? []
      if (!Array.isArray(entries) || entries.length > parameterCatalogLimits.choices) return bad(key)
      return entries.map((entry: unknown) => isObject(entry) && typeof entry[field] === 'number' && Number.isFinite(entry[field]) && typeof entry.description === 'string' ? { number: entry[field] as number, description: entry.description.slice(0, 500) } : bad(key))
    }
    const minimum = number('min'), maximum = number('max'), bits = choices('bitmask', 'index').map(({ number: index, description }) => ({ index, description }))
    if (minimum !== null && maximum !== null && minimum > maximum) bad('limits')
    if (bits.some(bit => !Number.isInteger(bit.index) || bit.index < 0 || bit.index > 31) || bits.length && type === 9) bad('bitmask')
    result.set(item.name, {
      id: item.name, type, default: number('default') ?? bad('default'), minimum, maximum, units: text('units'), summary: text('shortDesc'), group: text('group'),
      rebootRequired: flag('rebootRequired'), readOnly: flag('readOnly'), volatile: flag('volatile'), values: choices('values', 'value').map(({ number: value, description }) => ({ value, description })), bits,
    })
  }
  return result
}

type MetadataProtocol = Pick<AutopilotProtocol, 'readComponentMetadata' | 'readFile' | 'readFileChecksum'>
async function download(protocol: MetadataProtocol, path: string, maximumBytes: number, options: DriverOperationOptions) {
  const parts: Uint8Array[] = []
  const copy = await downloadVehicleFile(protocol, path, (bytes, _offset, next) => {
    if (next.sizeBytes > maximumBytes) throw new RangeError('Description exceeds its size limit')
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
 * Reads the description of every parameter from the vehicle, built together with its firmware. PX4 stores
 * one; ArduPilot does not and refuses. Nothing is fetched from the internet, even when the vehicle suggests it.
 */
export async function readParameterCatalog(protocol: MetadataProtocol, options: DriverOperationOptions = {}): Promise<ParameterCatalog> {
  const source = await protocol.readComponentMetadata(options), indexPath = vehicleMetadataPath(source.uri)
  const index = unpack(indexPath, (await download(protocol, indexPath, parameterCatalogLimits.indexBytes, options)).bytes, parameterCatalogLimits.indexBytes)
  if (fileChecksum(index) !== source.checksum) throw new Error('Vehicle index does not match the checksum it announced')
  const entries = readJson(index).metadataTypes, entry = Array.isArray(entries) ? (entries as unknown[]).filter(item => isObject(item) && item.type === parameterFile) as Record<string, unknown>[] : []
  if (entry.length !== 1) throw new Error('Vehicle index does not list one parameter description')
  const path = vehicleMetadataPath(entry[0]!.uri), file = await download(protocol, path, parameterCatalogLimits.packedBytes, options)
  if (entry[0]!.fileCrc !== file.checksum) throw new Error('Parameter description does not match the checksum in the index')
  return { path, checksum: file.checksum, parameters: parseParameterCatalog(unpack(path, file.bytes, parameterCatalogLimits.unpackedBytes)) }
}

/** Why the vehicle's own description rules a value out, or null when it does not. */
export function parameterValueProblem(description: ParameterDescription, value: number): string | null {
  const { id, type, minimum, maximum, values, bits, units } = description, unit = units ? ` ${units}` : ''
  // Vehicles store single precision, so 0.1 has to equal their own 0.1.
  const stored = type === 9 ? Math.fround(value) : value, same = (n: number) => type === 9 ? Math.fround(n) : n
  if (!Number.isFinite(stored) || type !== 9 && !Number.isInteger(value)) return `${id} needs ${type === 9 ? 'a finite number' : 'a whole number'}`
  if (description.readOnly) return `${id} is read-only`
  if (minimum !== null && stored < same(minimum)) return `${id} cannot be below ${minimum}${unit}`
  if (maximum !== null && stored > same(maximum)) return `${id} cannot be above ${maximum}${unit}`
  if (bits.length) {
    const known = bits.reduce((sum, bit) => sum + 2 ** bit.index, 0)
    if (stored < 0 || Number(BigInt(stored) & ~BigInt(known)) !== 0) return `${id} sets a switch the vehicle does not describe`
  }
  else if (values.length && minimum === null && maximum === null && !values.some(choice => same(choice.value) === stored)) return `${id} has no option ${value}`
  return null
}

/**
 * Writes one parameter only if the vehicle's own description allows the value, using the declared type.
 * This shows the value is one the firmware expects. It does not show that it is safe for this vehicle.
 */
export async function writeDescribedParameter(protocol: Pick<AutopilotProtocol, 'writeParameter'>, catalog: Pick<ParameterCatalog, 'parameters'>, id: string, value: number, options: DriverOperationOptions = {}): Promise<{ parameter: DriverParameter, rebootRequired: boolean }> {
  const description = catalog.parameters.get(id)
  if (!description) throw new RangeError(`The vehicle does not describe a parameter named ${id}`)
  const problem = parameterValueProblem(description, value)
  if (problem) throw new RangeError(problem)
  return { parameter: await protocol.writeParameter(id, value, description.type, options), rebootRequired: description.rebootRequired }
}
