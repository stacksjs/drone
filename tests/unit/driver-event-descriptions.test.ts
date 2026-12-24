import { expect, test } from 'bun:test'
import { describeVehicleEvent, parseEventCatalog, readEventCatalog } from '../../resources/functions/drone/drivers/event-descriptions'
import { fileChecksum } from '../../resources/functions/drone/drivers/vehicle-files'
import { px4EventId } from '../../resources/functions/drone/drivers/vehicle-events'

const sub = (name: string) => String(px4EventId(name) - 0x1000000)
const reasons = { type: 'uint8_t', entries: { 4: { name: 'command_external', description: 'external command' }, 6: { name: 'landing', description: 'landing' } } }
const document = (events: Record<string, unknown>, enums: Record<string, unknown> = {}) => ({
  version: 2, components: { 1: { namespace: 'px4', enums: { reason_t: reasons, ...enums }, event_groups: { default: { events: Object.fromEntries(Object.entries(events).map(([name, event]) => [sub(name), { name, ...event as object }])) } } } },
})
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
const say = (event: Record<string, unknown>, bytes: number[] = [], enums = {}) => describeVehicleEvent({ events: parseEventCatalog(encode(document({ sample: event }, enums))) }, { id: px4EventId('sample'), arguments: Uint8Array.from({ length: 40 }, (_, i) => bytes[i] ?? 0) })

test('an event reads as the sentence its own firmware wrote', () => {
  const armed = { message: 'Armed by {1}', arguments: [{ type: 'px4::reason_t', name: 'reason' }] }
  expect(say(armed, [4])).toEqual({ name: 'sample', group: 'default', message: 'Armed by external command', description: null })
  expect(say(armed, [200])?.message).toBe('Armed by (unknown: 200)')
  // The short form of a type name means the same namespace.
  expect(say({ message: '{1}', arguments: [{ type: 'reason_t', name: 'reason' }] }, [6])?.message).toBe('landing')
  expect(describeVehicleEvent({ events: parseEventCatalog(encode(document({ sample: { message: 'x' } }))) }, { id: 5, arguments: new Uint8Array(40) })).toBeNull()
})

test('numbers follow their packed order, size, sign, decimals and unit', () => {
  const bytes = new Uint8Array(40), view = new DataView(bytes.buffer)
  view.setInt8(0, -5); view.setUint16(1, 65535, true); view.setFloat32(3, 12.345, true); view.setBigUint64(7, 2n ** 63n, true); view.setFloat32(15, 0.1, true)
  const list = ['int8_t', 'uint16_t', 'float', 'uint64_t', 'float'].map((type, i) => ({ type, name: `a${i}` }))
  expect(say({ message: '{1} {2m} {3:.1m_v} {4} {5} {3:.0m/s}', arguments: list }, [...bytes])?.message).toBe('-5 65535 m 12.3 m 9223372036854775808 0.1 12 m/s')
  // Six 8-byte values need more room than an event has.
  expect(say({ message: '{5} {6}', arguments: Array.from({ length: 6 }, () => ({ type: 'uint64_t', name: 'a' })) })?.message).toBe('0 (not sent)')
})

test('switches are listed by name, with unknown ones shown by number', () => {
  const enums = { flags_t: { type: 'uint16_t', is_bitfield: true, separator: ', ', entries: { 1: { name: 'a', description: 'No data' }, 32768: { name: 'b', description: 'Stale' } } } }
  const event = { message: 'Failed: {1}', arguments: [{ type: 'flags_t', name: 'flags' }] }
  expect(say(event, [1, 0x80], enums)?.message).toBe('Failed: No data, Stale')
  expect(say(event, [2], enums)?.message).toBe('Failed: (unknown: 2)')
  expect(say(event, [], enums)?.message).toBe('Failed:')
})

test('markup is resolved once, and text inside a value is never treated as markup', () => {
  expect(say({ message: 'Set <param>COM_X</param>', description: 'See <a href="https://example.invalid/x">the guide</a>.<profile name="dev"> Internal {1}.</profile><profile name="!dev"> Ask support.</profile>' })).toMatchObject({ message: 'Set COM_X', description: 'See the guide (https://example.invalid/x). Ask support.' })
  expect(say({ message: '\\{1\\} \\<b\\> {9} {x} a < b' })?.message).toBe('{1} <b> {9} {x} a < b')
  const tricky = { odd_t: { type: 'uint8_t', entries: { 1: { name: 'a', description: '{1}<param>X</param>' } } } }
  expect(say({ message: '{1}', arguments: [{ type: 'odd_t', name: 'a' }] }, [1], tricky)?.message).toBe('{1}<param>X</param>')
  expect(say({ message: 'x'.repeat(9000) })?.message.length).toBe(2000)
})

test('an event with an unknown type keeps only its number, and malformed files are refused', () => {
  const events = parseEventCatalog(encode(document({ fine: { message: 'Fine' }, odd: { message: '{1}', arguments: [{ type: 'other::thing_t', name: 'a' }] } })))
  expect([...events.keys()]).toEqual([px4EventId('fine')])
  for (const broken of [{ version: 1, components: {} }, { version: 2, components: {} }, { version: 2, components: { 300: { namespace: 'px4' } } }, document({ a: { message: 5 } }), document({ a: { message: '', arguments: 'none' } }), document({ a: { message: '' } }, { bad_t: { type: 'float', entries: {} } }), document({ a: { message: '' } }, { bad_t: { type: 'uint8_t', entries: { x: { description: '' } } } })]) expect(() => parseEventCatalog(encode(broken))).toThrow()
})

test('the event file is found through the vehicle index', async () => {
  const events = encode(document({ sample: { message: 'Takeoff detected' } }))
  const index = encode({ version: 1, metadataTypes: [{ type: 4, uri: 'mftp://etc/extras/all_events.json', fileCrc: fileChecksum(events) }] })
  const files: Record<string, Uint8Array> = { '/etc/extras/general.json': index, '/etc/extras/all_events.json': events }
  const vehicle = {
    async readComponentMetadata() { return { uri: 'mftp://etc/extras/general.json', checksum: fileChecksum(index) } },
    async readFile(path: string, offset: number, length: number) { const all = files[path]!; return { bytes: all.subarray(offset, offset + length), sizeBytes: all.length, ended: false } },
    async readFileChecksum(path: string) { return fileChecksum(files[path]!) },
  }
  const catalog = await readEventCatalog(vehicle)
  expect(catalog.path).toBe('/etc/extras/all_events.json')
  expect(describeVehicleEvent(catalog, { id: px4EventId('sample'), arguments: new Uint8Array(40) })?.message).toBe('Takeoff detected')
  files['/etc/extras/all_events.json'] = encode(document({ sample: { message: 'Another build' } }))
  await expect(readEventCatalog(vehicle)).rejects.toThrow('does not match the checksum')
})
