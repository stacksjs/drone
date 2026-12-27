import type { DriverOperationOptions } from './protocol'
import type { MetadataProtocol } from './vehicle-descriptions'
import type { VehicleEvent } from './vehicle-events'
import { isObject, readDescriptionFile, readVersionedJson } from './vehicle-descriptions'

type BaseType = 'uint8_t' | 'int8_t' | 'uint16_t' | 'int16_t' | 'uint32_t' | 'int32_t' | 'uint64_t' | 'int64_t' | 'float'
interface EventChoices { bits: boolean, separator: string, entries: Map<bigint, string> }
interface EventArgument { type: BaseType, choices: EventChoices | null }
interface EventDefinition { name: string, group: string, message: string, description: string | null, arguments: EventArgument[] }
export interface EventCatalog { path: string, checksum: number, events: ReadonlyMap<number, EventDefinition> }
/** One event in the vehicle's own words. `group` marks calibration steps and arming checks. */
export interface DescribedEvent { name: string, group: string, message: string, description: string | null }

export const eventCatalogLimits = Object.freeze({
  packedBytes: 1024 * 1024,
  unpackedBytes: 16 * 1024 * 1024,
  events: 8192,
  arguments: 40,
  choices: 256,
  textCharacters: 2000,
  maxNameChars: 200,
  maxTemplateChars: 16384,
  maxChoiceChars: 500,
  maxSeparatorChars: 16,
})
const eventFile = 4
const sizes: Record<BaseType, number> = { uint8_t: 1, int8_t: 1, uint16_t: 2, int16_t: 2, uint32_t: 4, int32_t: 4, uint64_t: 8, int64_t: 8, float: 4 }
const isBaseType = (value: unknown): value is BaseType => typeof value === 'string' && Object.hasOwn(sizes, value)

const integerBounds: Record<Exclude<BaseType, 'float'>, readonly [bigint, bigint]> = {
  uint8_t: [0n, 0xFFn],
  int8_t: [-0x80n, 0x7Fn],
  uint16_t: [0n, 0xFFFFn],
  int16_t: [-0x8000n, 0x7FFFn],
  uint32_t: [0n, 0xFFFFFFFFn],
  int32_t: [-0x80000000n, 0x7FFFFFFFn],
  uint64_t: [0n, 0xFFFFFFFFFFFFFFFFn],
  int64_t: [-0x8000000000000000n, 0x7FFFFFFFFFFFFFFFn],
}

const maxExpandDepth = 8
const argPattern = /\{(\d{1,2})(?::(?:\.(\d))?)?([^{}\d:][^{}]{0,15})?\}/y
const tagPattern = /<([a-z]+)(?: ([a-z]+)="([^"]*)")?>/y
const sanitizeDisplay = (text: string) => text
  .replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '')
  .replace(/[\t\r\n]/g, ' ')
  .replace(/[\x00-\x1F\x7F-\x9F]/g, '')

export function parseEventCatalog(bytes: Uint8Array): Map<number, EventDefinition> {
  const bad = (what: string): never => { throw new Error(`Invalid event description: ${what}`) }
  const entries = (value: unknown, what: string) => value === undefined ? [] : isObject(value) ? Object.entries(value) : bad(what)
  const text = (value: unknown, what: string, maxLength: number = eventCatalogLimits.maxTemplateChars) => typeof value === 'string' && value.length <= maxLength ? value : bad(what)
  const whole = (value: string, limit: bigint, what: string) => { const number = /^\d{1,20}$/.test(value) ? BigInt(value) : -1n; return number >= 0n && number <= limit ? number : bad(what) }
  const enumValue = (value: string, type: Exclude<BaseType, 'float'>, what: string) => {
    if (!/^-?\d{1,20}$/.test(value)) bad(what)
    const number = BigInt(value)
    const [min, max] = integerBounds[type]
    if (number < min || number > max) bad(what)
    return number
  }
  const components = entries(readVersionedJson(bytes, 2).components, 'components').map(([id, item]) => isObject(item) ? { id: Number(whole(id, 255n, 'component')), space: text(item.namespace, 'namespace'), item } : bad('component'))

  const choices = new Map<string, { type: BaseType, choices: EventChoices }>()
  for (const { space, item } of components) for (const [name, value] of entries(item.enums, 'enums')) {
    if (!isObject(value) || !isBaseType(value.type) || value.type === 'float') return bad(`choices ${name}`)
    const enumType = value.type
    const list = entries(value.entries, name)
    if (list.length > eventCatalogLimits.choices) bad(`choices ${name}`)
    choices.set(`${space}::${name}`, { type: enumType, choices: {
      bits: value.is_bitfield === true,
      separator: value.separator === undefined ? '|' : text(value.separator, name, eventCatalogLimits.maxSeparatorChars),
      entries: new Map(list.map(([number, entry]) => [enumValue(number, enumType, name), isObject(entry) ? text(entry.description, name, eventCatalogLimits.maxChoiceChars) : bad(name)])),
    } })
  }

  const events = new Map<number, EventDefinition>()
  for (const { id, space, item } of components) for (const [group, content] of entries(item.event_groups, 'groups')) for (const [number, event] of entries(isObject(content) ? content.events : bad(group), group)) {
    if (!isObject(event)) return bad(group)
    const name = sanitizeDisplay(text(event.name, group, eventCatalogLimits.maxNameChars)).trim()
    const cleanGroup = sanitizeDisplay(group).trim()
    const key = id * 0x1000000 + Number(whole(number, 0xFFFFFFn, name)), list = event.arguments ?? []
    if (events.has(key) || events.size >= eventCatalogLimits.events) bad(events.has(key) ? `${name} is listed twice` : 'too many events')
    if (!Array.isArray(list) || list.length > eventCatalogLimits.arguments) return bad(name)
    const types = list.map((argument: unknown): EventArgument | null => {
      const type = isObject(argument) ? text(argument.type, name) : bad(name)
      return isBaseType(type) ? { type, choices: null } : choices.get(type.includes('::') ? type : `${space}::${type}`) ?? null
    })
    // Without every type the later arguments cannot be found, so this event keeps its number only.
    if (types.some(type => type === null)) continue
    events.set(key, { name, group: cleanGroup, message: text(event.message, name), description: event.description === undefined ? null : text(event.description, name), arguments: types as EventArgument[] })
  }
  if (!events.size) bad('no events')
  return events
}

/** Reads the wording of every event from the vehicle, built together with its firmware. PX4 only. */
export async function readEventCatalog(protocol: MetadataProtocol, options: DriverOperationOptions = {}): Promise<EventCatalog> {
  const file = await readDescriptionFile(protocol, eventFile, eventCatalogLimits, options)
  return { path: file.path, checksum: file.checksum, events: parseEventCatalog(file.bytes) }
}

function readArguments(definition: EventDefinition, bytes: Uint8Array): (number | bigint | null)[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let at = 0
  return definition.arguments.map(({ type }) => {
    const from = at
    at += sizes[type]
    if (at > bytes.length) return null
    switch (type) {
      case 'uint8_t': return BigInt(view.getUint8(from))
      case 'int8_t': return BigInt(view.getInt8(from))
      case 'uint16_t': return BigInt(view.getUint16(from, true))
      case 'int16_t': return BigInt(view.getInt16(from, true))
      case 'uint32_t': return BigInt(view.getUint32(from, true))
      case 'int32_t': return BigInt(view.getInt32(from, true))
      case 'uint64_t': return view.getBigUint64(from, true)
      case 'int64_t': return view.getBigInt64(from, true)
      case 'float': return view.getFloat32(from, true)
    }
  })
}

function show(argument: EventArgument, value: number | bigint | null, digits: number | null, unit: string): string {
  if (value === null) return '(not sent)'
  if (typeof value === 'bigint' && argument.choices) {
    const width = sizes[argument.type] * 8
    const { bits, separator, entries } = argument.choices
    const known = (key: bigint) => entries.get(key) ?? (bits ? entries.get(BigInt.asIntN(width, key)) : undefined) ?? `(unknown: ${key})`
    if (!bits) return known(value)
    const raw = BigInt.asUintN(width, value)
    if (raw === 0n) return entries.get(0n) ?? ''
    return Array.from({ length: width }, (_, i) => 1n << BigInt(i)).filter(bit => raw & bit).map(known).join(separator)
  }
  const number = typeof value === 'bigint' || !Number.isFinite(value) ? String(value) : digits === null ? String(Number(value.toPrecision(6))) : value.toFixed(digits)
  // PX4 marks heights apart from distances, so an app could convert them differently.
  return unit ? `${number} ${unit === 'm_v' ? 'm' : unit}` : number
}

function findBalancedClose(template: string, tag: string, from: number): number {
  const closeToken = `</${tag}>`
  const limit = Math.min(template.length, from + eventCatalogLimits.maxTemplateChars)
  let depth = 1
  for (let pos = from; pos < limit;) {
    if (template[pos] === '\\') { pos += 2; continue }
    if (template.startsWith(closeToken, pos)) {
      depth--
      if (depth === 0) return pos
      pos += closeToken.length
      continue
    }
    if (template[pos] === '<') {
      tagPattern.lastIndex = pos
      const nested = tagPattern.exec(template)
      if (nested && nested[1] === tag) {
        depth++
        pos += nested[0].length
        continue
      }
    }
    pos++
  }
  return -1
}

/** Fills one template in a single pass, so nothing inside a value is ever read as markup. */
function expand(template: string, definition: EventDefinition, values: (number | bigint | null)[], depth = 0): string {
  const chunks: string[] = []
  let length = 0
  const push = (piece: string) => {
    if (!piece || length >= eventCatalogLimits.textCharacters) return
    const take = piece.slice(0, eventCatalogLimits.textCharacters - length)
    chunks.push(take)
    length += take.length
  }
  for (let i = 0; i < template.length && length < eventCatalogLimits.textCharacters; i++) {
    const character = template[i]!
    if (character === '\\') { push(template[++i] ?? ''); continue }
    if (character === '{') {
      argPattern.lastIndex = i
      const match = argPattern.exec(template), index = match ? Number(match[1]) - 1 : -1, argument = definition.arguments[index]
      if (match && argument) { push(show(argument, values[index]!, match[2] === undefined ? null : Number(match[2]), match[3] ?? '')); i += match[0].length - 1; continue }
    }
    if (character === '<') {
      tagPattern.lastIndex = i
      const open = tagPattern.exec(template), end = open ? findBalancedClose(template, open[1]!, i + open[0].length) : -1
      if (open && end >= 0) {
        const [all, tag, key, value] = open, inside = template.slice(i + all.length, end)
        if (tag === 'param') push(inside)
        else if (tag === 'a') push(key === 'href' && value && value !== inside ? `${inside} (${value})` : inside)
        // Developer notes are left out. A note for everyone except developers is kept.
        else if (tag === 'profile' && key === 'name' && value?.startsWith('!') && depth < maxExpandDepth) push(expand(inside, definition, values, depth + 1))
        i = end + tag!.length + 2
        continue
      }
    }
    push(character)
  }
  return chunks.join('')
}
const fill = (template: string, definition: EventDefinition, values: (number | bigint | null)[]) => sanitizeDisplay(expand(template, definition, values)).trim().slice(0, eventCatalogLimits.textCharacters)

/** Says what an event means in the vehicle's own words, or null when its file does not list it. */
export function describeVehicleEvent(catalog: Pick<EventCatalog, 'events'>, event: Pick<VehicleEvent, 'id' | 'arguments'>): DescribedEvent | null {
  const definition = catalog.events.get(event.id)
  if (!definition) return null
  const values = readArguments(definition, event.arguments)
  return { name: definition.name, group: definition.group, message: fill(definition.message, definition, values), description: definition.description === null ? null : fill(definition.description, definition, values) || null }
}
