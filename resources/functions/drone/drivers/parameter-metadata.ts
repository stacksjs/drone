import type { DriverParameter, ParameterType } from './messages'
import type { AutopilotProtocol, DriverOperationOptions } from './protocol'
import type { MetadataProtocol } from './vehicle-descriptions'
import { isObject, readDescriptionFile, readVersionedJson } from './vehicle-descriptions'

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

export const parameterCatalogLimits = Object.freeze({ packedBytes: 1024 * 1024, unpackedBytes: 16 * 1024 * 1024, parameters: 8192, choices: 256 })
const types: Record<string, ParameterType> = { Uint8: 1, Int8: 2, Uint16: 3, Int16: 4, Uint32: 5, Int32: 6, Float: 9 }
const bitWidths: Record<ParameterType, number> = { 1: 8, 2: 8, 3: 16, 4: 16, 5: 32, 6: 32, 9: 0 }
const typeRanges: Record<ParameterType, readonly [number, number] | null> = {
  1: [0, 0xFF],
  2: [-0x80, 0x7F],
  3: [0, 0xFFFF],
  4: [-0x8000, 0x7FFF],
  5: [0, 0xFFFFFFFF],
  6: [-0x80000000, 0x7FFFFFFF],
  9: null,
}
const parameterFile = 1
const sanitizeMetadataText = (value: string) => value
  .replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '')
  .replace(/[\t\r\n]/g, ' ')
  .replace(/[\x00-\x1F\x7F-\x9F]/g, '')
  .slice(0, 500)

export function parseParameterCatalog(bytes: Uint8Array): Map<string, ParameterDescription> {
  const list = readVersionedJson(bytes, 1).parameters, result = new Map<string, ParameterDescription>()
  if (!Array.isArray(list) || !list.length || list.length > parameterCatalogLimits.parameters) throw new Error('Description has an invalid parameter list')
  for (const item of list as unknown[]) {
    const bad = (what: string): never => { throw new Error(`Invalid description of ${isObject(item) && typeof item.name === 'string' ? item.name.slice(0, 32) : 'a parameter'}: ${what}`) }
    if (!isObject(item) || typeof item.name !== 'string' || !/^[\x21-\x7E]{1,16}$/.test(item.name)) return bad('name')
    if (result.has(item.name)) bad('listed twice')
    const type = typeof item.type === 'string' && Object.hasOwn(types, item.type) ? types[item.type]! : bad('type')
    const bounds = typeRanges[type]
    const inTypeRange = (n: number) => type === 9 ? Number.isFinite(Math.fround(n)) : (bounds !== null && n >= bounds[0] && n <= bounds[1])
    const number = (key: string) => item[key] === undefined ? null : typeof item[key] === 'number' && Number.isFinite(item[key]) && (type === 9 || Number.isInteger(item[key])) && inTypeRange(item[key] as number) ? item[key] as number : bad(key)
    const text = (key: string) => item[key] === undefined ? null : typeof item[key] === 'string' ? sanitizeMetadataText(item[key] as string) : bad(key)
    const flag = (key: string) => item[key] === undefined ? false : typeof item[key] === 'boolean' ? item[key] as boolean : bad(key)
    const choices = (key: 'values' | 'bitmask', field: 'value' | 'index') => {
      const entries = item[key] ?? []
      if (!Array.isArray(entries) || entries.length > parameterCatalogLimits.choices) return bad(key)
      return entries.map((entry: unknown) => {
        if (!isObject(entry) || typeof entry[field] !== 'number' || !Number.isFinite(entry[field]) || typeof entry.description !== 'string') return bad(key)
        if (key === 'values' && ((type !== 9 && !Number.isInteger(entry[field])) || !inTypeRange(entry[field] as number))) return bad(key)
        return { number: entry[field] as number, description: sanitizeMetadataText(entry.description) }
      })
    }
    const minimum = number('min'), maximum = number('max'), bits = choices('bitmask', 'index').map(bit => ({ index: bit.number, description: bit.description }))
    if (minimum !== null && maximum !== null && minimum > maximum) bad('limits')
    const seenBits = new Set<number>()
    const maxBit = bitWidths[type] - 1
    if (bits.some(bit => !Number.isInteger(bit.index) || bit.index < 0 || bit.index > maxBit || seenBits.has(bit.index) || !seenBits.add(bit.index)) || (bits.length && type === 9)) bad('bitmask')
    result.set(item.name, {
      id: item.name, type, default: number('default') ?? bad('default'), minimum, maximum, units: text('units'), summary: text('shortDesc'), group: text('group'),
      rebootRequired: flag('rebootRequired'), readOnly: flag('readOnly'), volatile: flag('volatile'), values: choices('values', 'value').map(choice => ({ value: choice.number, description: choice.description })), bits,
    })
  }
  return result
}

/** Reads the description of every parameter from the vehicle, built together with its firmware. PX4 only. */
export async function readParameterCatalog(protocol: MetadataProtocol, options: DriverOperationOptions = {}): Promise<ParameterCatalog> {
  const file = await readDescriptionFile(protocol, parameterFile, parameterCatalogLimits, options)
  return { path: file.path, checksum: file.checksum, parameters: parseParameterCatalog(file.bytes) }
}

/** Why the vehicle's own description rules a value out, or null when it does not. */
export function parameterValueProblem(description: ParameterDescription, value: number): string | null {
  const { id, type, minimum, maximum, values, bits, units } = description, unit = units ? ` ${units}` : ''
  // Vehicles store single precision, so 0.1 has to equal their own 0.1.
  const stored = type === 9 ? Math.fround(value) : value, same = (n: number) => type === 9 ? Math.fround(n) : n
  if (!Number.isFinite(stored) || type !== 9 && !Number.isInteger(value)) return `${id} needs ${type === 9 ? 'a finite number' : 'a whole number'}`
  if (description.readOnly) return `${id} is read-only`
  const bounds = typeRanges[type]
  if (bounds && (stored < bounds[0] || stored > bounds[1])) return `${id} is outside its ${bounds[0]}..${bounds[1]} type range`
  if (minimum !== null && stored < same(minimum)) return `${id} cannot be below ${minimum}${unit}`
  if (maximum !== null && stored > same(maximum)) return `${id} cannot be above ${maximum}${unit}`
  if (bits.length) {
    const known = bits.reduce((mask, bit) => mask | (1n << BigInt(bit.index)), 0n)
    const raw = BigInt.asUintN(bitWidths[type], BigInt(stored))
    if ((raw & ~known) !== 0n) return `${id} sets a switch the vehicle does not describe`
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
