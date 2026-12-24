import type { DriverFilePart } from '../../resources/functions/drone/drivers'
import { expect, test } from 'bun:test'
import { crc32 } from 'node:zlib'
import { parameterCatalogLimits, parameterValueProblem, parseParameterCatalog, readParameterCatalog, writeDescribedParameter } from '../../resources/functions/drone/drivers/parameter-metadata'
import { createDriverProtocol } from '../../resources/functions/drone/drivers/protocol'
import { parseComponentMetadata, vehicleMetadataPath } from '../../resources/functions/drone/drivers/vehicle-descriptions'
import { fileChecksum } from '../../resources/functions/drone/drivers/vehicle-files'
import { unpackXz } from '../../resources/functions/drone/drivers/xz'
import { decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import fixture from '../fixtures/drivers/metadata.json'
import vectors from '../fixtures/drivers/wire.json'

const bytes = (base64: string) => Uint8Array.fromBase64(base64)
/** The same formula the fixture was packed from: noise, slow text and runs. */
const sample = Uint8Array.from({ length: fixture.xz.length }, (() => {
  let s = 1
  return (_: unknown, i: number) => { s = s * 48271 % 2147483647; return i % 512 < 96 ? s >> 8 & 255 : i % 512 < 384 ? 65 + Math.floor(i / 7) % 26 : 32 }
})())

test('xz files packed by another program unpack to the original for every checksum and model setting', () => {
  expect(crc32(sample)).toBe(fixture.xz.crc32)
  for (const packed of Object.values(fixture.xz.packed)) expect(Buffer.from(unpackXz(bytes(packed), sample.length)).equals(Buffer.from(sample))).toBe(true)
})

test('damaged, cut short and oversized xz files are refused', () => {
  const good = bytes(fixture.xz.packed.crc64)
  expect(() => unpackXz(good, sample.length - 1)).toThrow('size limit')
  for (let i = 0; i < good.length; i += 37) {
    const damaged = good.slice()
    damaged[i] = damaged[i]! ^ 1 << i % 8
    expect(() => unpackXz(damaged, sample.length)).toThrow()
  }
  for (const length of [0, 12, 31, 32, good.length - 4, good.length - 1]) expect(() => unpackXz(good.subarray(0, length), sample.length)).toThrow('Invalid xz file')
  expect(() => unpackXz(new Uint8Array(64), 100)).toThrow('not an xz file')
  for (const limit of [0, 1.5, 2 ** 30]) expect(() => unpackXz(good, limit)).toThrow(RangeError)
})

/** Serves files from memory the way the protocol does, in pieces with a checksum of the stored copy. */
function vehicle(change: { uri?: string, indexChecksum?: number, files?: Record<string, Uint8Array> } = {}) {
  const files: Record<string, Uint8Array> = { ...Object.fromEntries(Object.entries(fixture.vehicle.files).map(([path, data]) => [path, bytes(data)])), ...change.files }, read: string[] = []
  const file = (path: string) => { if (!files[path]) throw new Error(`no file ${path}`); return files[path] }
  return {
    read,
    async readComponentMetadata() { return { uri: change.uri ?? fixture.vehicle.uri, checksum: change.indexChecksum ?? fixture.vehicle.indexChecksum } },
    async readFile(path: string, offset: number, length: number): Promise<DriverFilePart> { read.push(path); const all = file(path), part = all.subarray(offset, offset + Math.min(length, 200)); return { bytes: part, sizeBytes: all.length, ended: false } },
    async readFileChecksum(path: string) { return fileChecksum(file(path)) },
  }
}

test('the catalog is read from the vehicle through its own index', async () => {
  const from = vehicle(), catalog = await readParameterCatalog(from)
  expect([...new Set(from.read)]).toEqual(['/etc/extras/component_general.json.xz', '/etc/extras/parameters.json.xz'])
  expect(catalog.path).toBe('/etc/extras/parameters.json.xz')
  expect(catalog.parameters.size).toBe(4)
  expect(catalog.parameters.get('MPC_XY_VEL_MAX')).toEqual({ id: 'MPC_XY_VEL_MAX', type: 9, default: 12, minimum: 0.1, maximum: 20, units: 'm/s', summary: 'Maximum horizontal velocity', group: 'Multicopter Position Control', rebootRequired: false, readOnly: false, volatile: false, values: [], bits: [] })
  expect(catalog.parameters.get('COM_FLIGHT_UUID')).toMatchObject({ type: 6, readOnly: true, volatile: true, minimum: 0, maximum: null })
})

test('a wrong checksum, a web address or another component stops the read', async () => {
  await expect(readParameterCatalog(vehicle({ indexChecksum: 1 }))).rejects.toThrow('does not match the checksum it announced')
  // A parameter file from another build no longer matches the index.
  await expect(readParameterCatalog(vehicle({ files: { '/etc/extras/parameters.json.xz': bytes(fixture.xz.packed.crc64) } }))).rejects.toThrow('does not match the checksum in the index')
  await expect(readParameterCatalog(vehicle({ files: { '/etc/extras/parameters.json.xz': new Uint8Array(parameterCatalogLimits.packedBytes + 1) } }))).rejects.toThrow('size limit')
  for (const uri of ['https://example.invalid/general.json.xz', 'file:///etc/passwd', '', 'mftp://', 'mftp:///', 'mftp:////etc']) expect(() => vehicleMetadataPath(uri)).toThrow('not stored on the vehicle')
  expect(() => vehicleMetadataPath('mftp://[;comp=100]/general.json')).toThrow('another component')
  expect(() => vehicleMetadataPath('mftp://etc/../secret')).toThrow(RangeError)
  expect([vehicleMetadataPath('mftp://etc/extras/a.json'), vehicleMetadataPath('mftp:///etc/extras/a.json')]).toEqual(['/etc/extras/a.json', '/etc/extras/a.json'])
})

test('malformed descriptions are refused by name', () => {
  const parse = (item: unknown, version = 1) => parseParameterCatalog(new TextEncoder().encode(JSON.stringify({ version, parameters: [item] })))
  const fine = { name: 'A', type: 'Int32', default: 1 }
  expect(parse(fine).size).toBe(1)
  expect(() => parse(fine, 2)).toThrow('unsupported version')
  for (const [change, what] of [[{ name: 'has space' }, 'name'], [{ name: 'SEVENTEEN_LETTERS' }, 'name'], [{ type: 'Int64' }, 'type'], [{ type: 'toString' }, 'type'], [{ default: 1.5 }, 'default'], [{ default: undefined }, 'default'], [{ min: 'low' }, 'min'], [{ min: 3, max: 2 }, 'limits'], [{ readOnly: 'yes' }, 'readOnly'], [{ bitmask: [{ index: 40, description: '' }] }, 'bitmask'], [{ values: [{ value: 1 }] }, 'values']] as const) expect(() => parse({ ...fine, ...change })).toThrow(what)
  expect(() => parseParameterCatalog(new TextEncoder().encode(JSON.stringify({ version: 1, parameters: [fine, fine] })))).toThrow('listed twice')
  expect(() => parseParameterCatalog(new TextEncoder().encode('{"version":1,"parameters":[]}'))).toThrow('parameter list')
})

test('a write outside the description never reaches the vehicle', async () => {
  const catalog = await readParameterCatalog(vehicle()), sent: unknown[] = []
  const protocol = { async writeParameter(id: string, value: number, type: 1 | 2 | 3 | 4 | 5 | 6 | 9) { sent.push([id, value, type]); return { id, value, type, count: 4, index: 0 } } }
  const problem = (id: string, value: number) => parameterValueProblem(catalog.parameters.get(id)!, value)
  expect(problem('MPC_XY_VEL_MAX', 20)).toBeNull()
  // The vehicle reports its own lower limit back in single precision.
  expect(problem('MPC_XY_VEL_MAX', Math.fround(0.1))).toBeNull()
  expect(problem('MPC_XY_VEL_MAX', 20.1)).toBe('MPC_XY_VEL_MAX cannot be above 20 m/s')
  expect(problem('MPC_XY_VEL_MAX', 0)).toBe('MPC_XY_VEL_MAX cannot be below 0.1 m/s')
  expect(problem('MPC_XY_VEL_MAX', Number.NaN)).toContain('finite number')
  expect(problem('COM_RCL_EXCEPT', 3)).toBeNull()
  expect(problem('COM_RCL_EXCEPT', 4)).toContain('does not describe')
  expect(problem('COM_RCL_EXCEPT', 1.5)).toContain('whole number')
  expect(problem('SYS_HITL', -1)).toBeNull()
  expect(problem('SYS_HITL', 1)).toBe('SYS_HITL has no option 1')
  expect(problem('COM_FLIGHT_UUID', 5)).toBe('COM_FLIGHT_UUID is read-only')
  await expect(writeDescribedParameter(protocol, catalog, 'MPC_XY_VEL_MAX', 21)).rejects.toThrow('cannot be above')
  await expect(writeDescribedParameter(protocol, catalog, 'NOT_THERE', 1)).rejects.toThrow('does not describe')
  expect(sent).toEqual([])
  expect(await writeDescribedParameter(protocol, catalog, 'SYS_HITL', 2)).toMatchObject({ rebootRequired: true, parameter: { value: 2 } })
  expect(sent).toEqual([['SYS_HITL', 2, 6]])
})

test('the vehicle is asked once for its index address, and a refusal is reported as one', async () => {
  let now = 0, seq = 0
  const sent: { id: number, payload: Uint8Array }[] = []
  const protocol = createDriverProtocol({ driver: 'px4', kind: 'sitl', systemId: 1, componentId: 1, now: () => now, transmit(id, payload) { if (id !== 0) sent.push({ id, payload: payload.slice() }) } })
  const deliver = (id: number, payload: Uint8Array) => protocol.receive(decodeDatagram(encodeFrameV2(id, payload, seq++ % 256, 1, 1))[0]!)
  const ack = (result = 0) => { const p = new Uint8Array(10); new DataView(p.buffer).setUint16(0, 512, true); p[2] = result; p.set([245, 191], 8); deliver(77, p) }
  deliver(0, Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3))
  const discovered = protocol.discover(), version = decodeDatagram(Uint8Array.fromHex(vectors.packets.version))[0]!.payload.slice()
  new DataView(version.buffer).setBigUint64(0, 8204n | 16n, true)
  deliver(148, version); ack(); await discovered
  sent.length = 0
  const answer = new Uint8Array(108)
  new DataView(answer.buffer).setUint32(4, 0xDEADBEEF, true)
  answer.set(new TextEncoder().encode(fixture.vehicle.uri), 8)
  const asked = protocol.readComponentMetadata()
  deliver(397, answer); now += 5; ack()
  expect(await asked).toEqual({ uri: fixture.vehicle.uri, checksum: 0xDEADBEEF })
  expect(sent.map(({ id, payload }) => [id, new DataView(payload.buffer).getFloat32(0, true), new DataView(payload.buffer).getUint16(28, true)])).toEqual([[76, 397, 512]])
  const refused = protocol.readComponentMetadata()
  ack(3)
  await expect(refused).rejects.toMatchObject({ code: 'rejected' })
  expect(() => parseComponentMetadata(decodeDatagram(encodeFrameV2(397, new Uint8Array(108), 0, 1, 1))[0]!)).toThrow('no description')
  protocol.close()
})
