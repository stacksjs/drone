import { describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCameraPacketReader, parseCameraPacket } from '../../resources/functions/drone/camera/protocol'
import { regionsBrokenAt } from '../../resources/functions/drone/drivers/route-fence'
import { modeRequest, parseLandedState, unsafeCommand } from '../../resources/functions/drone/drivers/vehicle-state'
import { readBoundedRegularBytes } from '../../resources/functions/drone/x500/camera-probes'
import { runX500DoctorAsync } from '../../resources/functions/drone/x500/doctor'
import { createLinuxUsbAdapters } from '../../resources/functions/drone/x500/usb'

describe('Wave 8 Chunk 14b: security-sensitive helper unit coverage', () => {
  it('W8-14.13: readBoundedRegularBytes reads regular files, resolves system symlinks, and rejects broken symlinks, directories and oversize files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wave8-cam-probe-'))
    try {
      const okFile = join(dir, 'ok.rpk')
      writeFileSync(okFile, new Uint8Array([1, 2, 3, 4]))
      const bytes = readBoundedRegularBytes(okFile, 16)
      expect(bytes).toEqual(new Uint8Array([1, 2, 3, 4]))

      // Oversize rejected
      expect(readBoundedRegularBytes(okFile, 2)).toBeNull()

      // Symlink to valid regular file resolves cleanly via realpathSync + O_NOFOLLOW
      const linkFile = join(dir, 'link.rpk')
      symlinkSync(okFile, linkFile)
      expect(readBoundedRegularBytes(linkFile, 16)).toEqual(new Uint8Array([1, 2, 3, 4]))

      // Broken symlink rejected
      const brokenLink = join(dir, 'broken.rpk')
      symlinkSync(join(dir, 'missing.rpk'), brokenLink)
      expect(readBoundedRegularBytes(brokenLink, 16)).toBeNull()

      // Directory and missing file rejected
      expect(readBoundedRegularBytes(dir, 16)).toBeNull()
      expect(readBoundedRegularBytes(join(dir, 'missing.rpk'), 16)).toBeNull()
    }
    finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('W8-14.13: drivers/vehicle-state enforces modeRequest, parseLandedState and unsafeCommand', () => {
    expect(modeRequest('ardupilot', 'guided')).toEqual({ params: [1, 4], customMode: 4 })
    expect(modeRequest('px4', 'guided')).toBeNull()
    expect(modeRequest('px4', 'takeoff')).toEqual({ params: [1, 4, 2], customMode: 4 * 0x10000 + 2 * 0x1000000 })

    expect(parseLandedState({ version: 2, sequence: 1, systemId: 1, componentId: 1, id: 245, signed: false, payload: new Uint8Array([0, 1]) })).toBe('on-ground')
    expect(() => parseLandedState({ version: 2, sequence: 1, systemId: 1, componentId: 1, id: 245, signed: false, payload: new Uint8Array([0, 99]) })).toThrow('Invalid landed state')

    expect(unsafeCommand('ardupilot', 400, [1, 21196])).toContain('Forced arming')
    expect(unsafeCommand('px4', 400, [0, 2989])).toContain('Forced arming')
    expect(unsafeCommand('px4', 22, [0, 0, 0, 0, 0, 0, 10])).toContain('takeoff mode')
    expect(unsafeCommand('ardupilot', 22, [0, 0, 0, 0, 0, 0, 10])).toBeNull()
  })

  it('W8-14.13: drivers/route-fence regionsBrokenAt detects inclusion and exclusion violations', () => {
    const regions = [
      { kind: 'circle' as const, rule: 'stay-inside' as const, center: { latitudeDeg: 37, longitudeDeg: -122 }, radiusM: 50 },
      { kind: 'circle' as const, rule: 'stay-outside' as const, center: { latitudeDeg: 37, longitudeDeg: -122 }, radiusM: 10 },
    ]
    // Inside stay-outside circle (at center) -> breaks region 1
    expect(regionsBrokenAt({ latitudeDeg: 37, longitudeDeg: -122 }, regions)).toEqual([1])
    // Between 10 m and 50 m -> breaks neither
    expect(regionsBrokenAt({ latitudeDeg: 37.00025, longitudeDeg: -122 }, regions)).toEqual([])
    // Outside 50 m stay-inside circle -> breaks region 0
    expect(regionsBrokenAt({ latitudeDeg: 37.002, longitudeDeg: -122 }, regions)).toEqual([0])
  })

  it('W8-14.13: camera/protocol validates version, sequence, monotonic bootNs, preview and replay counter', () => {
    const bootNs = 1_000_000_000n
    const validPacket = {
      version: 2,
      sequence: 1,
      sensorBootNs: '999000000',
      inferenceCounter: 1,
      detections: [{ label: 'person', confidence: 0.9, box: { x: 0.1, y: 0.1, width: 0.2, height: 0.3 } }],
    }
    const parsed = parseCameraPacket(validPacket, 100, bootNs)
    expect(parsed.frame.sequence).toBe(1)
    expect(parsed.counter).toBe(1)

    // Invalid preview payloads (null or bad base64) rejected
    expect(() => parseCameraPacket({ ...validPacket, jpeg: null }, 100, bootNs)).toThrow('Invalid camera preview')
    expect(() => parseCameraPacket({ ...validPacket, jpeg: 'not-valid-base64!!!' }, 100, bootNs)).toThrow('Invalid camera preview')

    // Stale (>500ms) and future (<0ns) rejected
    expect(() => parseCameraPacket({ ...validPacket, sensorBootNs: '100000000' }, 100, bootNs)).toThrow('Stale or future')
    expect(() => parseCameraPacket({ ...validPacket, sensorBootNs: '1000000001' }, 100, bootNs)).toThrow('Stale or future')

    // Reader rejects repeated counter or non-advancing timestamp
    const read = createCameraPacketReader()
    expect(read(validPacket, 100, bootNs).frame.sequence).toBe(1)
    expect(() => read({ ...validPacket, sequence: 2, sensorBootNs: '999000000', inferenceCounter: 2 }, 101, bootNs)).toThrow('Repeated or reordered')
    expect(() => read({ ...validPacket, sequence: 2, sensorBootNs: '999500000', inferenceCounter: 1 }, 101, bootNs)).toThrow('Repeated or reordered')
  })

  it('W8-14.13 & W9-14.11: x500/doctor runX500DoctorAsync and x500/usb createLinuxUsbAdapters behave accurately on real temp files', async () => {
    const adapters = createLinuxUsbAdapters()
    expect(typeof adapters.listTtys).toBe('function')
    expect(typeof adapters.readSysfsText).toBe('function')
    expect(typeof adapters.listSymlinks).toBe('function')
    expect(typeof adapters.isReadable).toBe('function')
    expect(typeof adapters.isModemManagerActive).toBe('function')
    expect(typeof adapters.isDialoutMember).toBe('function')

    const dir = mkdtempSync(join(tmpdir(), 'wave9-usb-adapters-'))
    try {
      const sampleFile = join(dir, 'idVendor')
      writeFileSync(sampleFile, '  26ac\n', 'utf8')
      expect(adapters.readSysfsText(sampleFile)).toBe('26ac')
      expect(adapters.readSysfsText(join(dir, 'missing'))).toBeNull()
      expect(adapters.isReadable(sampleFile)).toBe(true)
      expect(adapters.isReadable(join(dir, 'missing'))).toBe(false)
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }

    const report = await runX500DoctorAsync({
      rootDir: process.cwd(),
    })
    expect(report.physicalFlightEnabled).toBe(false)
    expect(Array.isArray(report.checks)).toBe(true)
    expect(report.checks.length).toBeGreaterThan(0)
  })
})
