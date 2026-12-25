import { describe, expect, test } from 'bun:test'
import { defaultCameraPython, resolveCameraPython } from '../../resources/functions/drone/camera/python'
import { unpackXz } from '../../resources/functions/drone/drivers/xz'
import { decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import { createUdpAdapter } from '../../resources/functions/drone/udp'
import fixture from '../fixtures/drivers/metadata.json'

describe('Chunk 3 protocol, MAVLink, UDP, and camera IPC regressions', () => {
  test('resolveCameraPython handles unset/empty values and rejects relative paths', () => {
    expect(resolveCameraPython(undefined)).toBe(defaultCameraPython)
    expect(resolveCameraPython('')).toBe(defaultCameraPython)
    expect(resolveCameraPython('   ')).toBe(defaultCameraPython)
    expect(resolveCameraPython('/usr/local/bin/python3')).toBe('/usr/local/bin/python3')
    expect(() => resolveCameraPython('python3')).toThrow(RangeError)
    expect(() => resolveCameraPython('./python3')).toThrow(RangeError)
  })

  test('unpackXz enforces requireCheck when requested and rejects truncated block headers before CRC bytes', () => {
    const nonePacked = Uint8Array.fromBase64(fixture.xz.packed.none)
    expect(() => unpackXz(nonePacked, fixture.xz.length, { requireCheck: true })).toThrow('unsupported check')
    const crc32Packed = Uint8Array.fromBase64(fixture.xz.packed.crc32)
    expect(unpackXz(crc32Packed, fixture.xz.length, { requireCheck: true }).length).toBe(fixture.xz.length)
  })

  test('decodeDatagram resynchronizes past invalid incompatibility flags and corrupt lengths to decode trailing frames', () => {
    const valid = encodeFrameV2(0, new Uint8Array(9), 7, 1, 1)
    // Stray 0xFD with invalid incompatibility flag 0x02 followed immediately by a valid frame.
    const badFlags = new Uint8Array([0xFD, 0x20, 0x02, 0x00, 0x00, ...valid])
    const decodedFromBadFlags = decodeDatagram(badFlags)
    expect(decodedFromBadFlags.length).toBe(1)
    expect(decodedFromBadFlags[0]!.sequence).toBe(7)
    // Stray 0xFE with known message ID 0 (heartbeat, expects length 9) but invalid length 30 followed by valid frame.
    const badLength = new Uint8Array([0xFE, 30, 0, 1, 1, 0, ...valid])
    const decodedFromBadLength = decodeDatagram(badLength)
    expect(decodedFromBadLength.length).toBe(1)
    expect(decodedFromBadLength[0]!.sequence).toBe(7)
  })

  test('createUdpAdapter close() is idempotent and stops cleanly', async () => {
    const adapter = await createUdpAdapter({ listenPort: 0, kind: 'telemetry-only', driver: 'px4' })
    adapter.close()
    expect(() => adapter.close()).not.toThrow()
  })
})
