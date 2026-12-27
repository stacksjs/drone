import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseParameterCatalog } from '../../resources/functions/drone/drivers/parameter-metadata'
import { parsePlanItem, planItemPayload, rallyPoints } from '../../resources/functions/drone/drivers/plan-items'
import { createSigningStore, openSigningStore } from '../../resources/functions/drone/drivers/signing-store'
import { vehicleMetadataPath } from '../../resources/functions/drone/drivers/vehicle-descriptions'
import { createMavlinkSigning } from '../../resources/functions/drone/drivers/signing'
import { decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'

describe('Wave 7 Chunk 3 MAVLink drivers and protocol hardening', () => {
  test('decodeDatagram resynchronizes byte-by-byte past unsigned garbage under strict signing', () => {
    const key = new Uint8Array(32).fill(7)
    const signing = createMavlinkSigning({ key, linkId: 1, timestamp: () => 100n })
    const hbPayload = new Uint8Array(9)
    hbPayload[4] = 2
    hbPayload[5] = 12
    const signedHb = encodeFrameV2(0, hbPayload, 1, 1, 1, signing)
    // Leading fake unsigned MAVLink2 header claiming 200-byte payload for unknown msgId 9999.
    const fakeHeader = new Uint8Array([0xFD, 200, 0, 0, 0, 1, 1, 0x0F, 0x27, 0x00])
    const datagram = new Uint8Array(fakeHeader.length + signedHb.length)
    datagram.set(fakeHeader, 0)
    datagram.set(signedHb, fakeHeader.length)
    const verifier = createMavlinkSigning({ key, linkId: 1, timestamp: () => 0n })
    const decoded = decodeDatagram(datagram, verifier)
    expect(decoded.length).toBe(1)
    expect(decoded[0]!.id).toBe(0)
  })

  test('vehicleMetadataPath preserves @-prefixed virtual MAVFTP URIs', () => {
    expect(vehicleMetadataPath('mftp://@PARAM/param.pck')).toBe('@PARAM/param.pck')
    expect(vehicleMetadataPath('mftp:///etc/param.json')).toBe('/etc/param.json')
  })

  test('signing store tolerates gradual NTP slew over multi-week sessions while still catching >60 s steps', () => {
    const dir = mkdtempSync(join(tmpdir(), 'drone-signing-slew-'))
    try {
      let monoMs = 0
      let wallMs = Date.UTC(2026, 0, 1)
      const storeDir = join(dir, 'store')
      const key = Uint8Array.from({ length: 32 }, (_, i) => (i * 17 + 5) & 0xFF)
      createSigningStore(storeDir, key, { wallMs: () => wallMs, monotonicMs: () => monoMs })
      const store = openSigningStore(storeDir, {
        wallMs: () => wallMs,
        monotonicMs: () => monoMs,
      })
      const link = store.link(1)
      try {
        // Simulate 14 days of 100 ppm crystal drift (120.96 s cumulative drift) in 1-hour steps (~0.36 s/hr).
        for (let hour = 0; hour < 14 * 24; hour++) {
          monoMs += 3_600_000
          wallMs += 3_600_360
          expect(typeof link.timestamp()).toBe('bigint')
        }
        // A sudden 90 s wall step must still fault immediately.
        monoMs += 1_000
        wallMs += 91_000
        expect(() => link.timestamp()).toThrow('stepped')
      }
      finally {
        link.close()
        store.close()
      }
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('parseParameterCatalog strips ANSI/control characters and rejects non-integer integer-param choices', () => {
    const raw = new TextEncoder().encode(JSON.stringify({
      version: 1,
      parameters: [{
        name: 'TEST_INT',
        type: 'Int32',
        default: 1,
        shortDesc: 'Safe \x1b[31mred\x1b[0m\nline',
        units: 'm\x07',
        values: [{ value: 1, description: 'One\x1b[2J' }],
      }],
    }))
    const parsed = parseParameterCatalog(raw)
    expect(parsed.get('TEST_INT')?.summary).toBe('Safe red line')
    expect(parsed.get('TEST_INT')?.units).toBe('m')
    expect(parsed.get('TEST_INT')?.values[0]?.description).toBe('One')

    const badChoice = new TextEncoder().encode(JSON.stringify({
      version: 1,
      parameters: [{
        name: 'TEST_INT',
        type: 'Int32',
        default: 1,
        values: [{ value: 1.5, description: 'Fractional' }],
      }],
    }))
    expect(() => parseParameterCatalog(badChoice)).toThrow('values')
  })

  test('parsePlanItem and rallyPoints enforce +-10000 m rally altitude bounds and reject unsupported params', () => {
    const payload = planItemPayload({ latitudeDeg: 10, longitudeDeg: 20, altitudeM: 50, command: 5100, frame: 6, value: 0 }, 0, 2, 1, 1)
    const view = new DataView(payload.buffer)
    view.setFloat32(24, 25000, true)
    expect(() => parsePlanItem({ id: 73, payload, systemId: 1, componentId: 1, sequence: 0, version: 2, signed: false })).toThrow('Rally altitude')
    expect(() => rallyPoints([{ latitudeDeg: 10, longitudeDeg: 20, altitudeM: 25000, command: 5100, frame: 6, value: 0 }])).toThrow('Rally altitude')

    const badParam = planItemPayload({ latitudeDeg: 10, longitudeDeg: 20, altitudeM: 50, command: 5100, frame: 6, value: 0 }, 0, 2, 1, 1)
    new DataView(badParam.buffer).setFloat32(4, 1, true)
    expect(() => parsePlanItem({ id: 73, payload: badParam, systemId: 1, componentId: 1, sequence: 0, version: 2, signed: false })).toThrow('unsupported')
  })

  test('a fence item that PX4 marks as current is still read', () => {
    const item = { latitudeDeg: 10, longitudeDeg: 20, altitudeM: 0, command: 5001, frame: 5, value: 4 } as const
    const payload = planItemPayload(item, 0, 1, 1, 1)
    payload[35] = 1
    expect(parsePlanItem({ id: 73, payload, systemId: 1, componentId: 1, sequence: 0, version: 2, signed: false })).toEqual(item)
    payload[35] = 2
    expect(() => parsePlanItem({ id: 73, payload, systemId: 1, componentId: 1, sequence: 0, version: 2, signed: false })).toThrow('unsupported')
  })
})
