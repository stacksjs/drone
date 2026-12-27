import { describe, expect, test } from 'bun:test'
import { createCalibratedCamera } from '../../resources/functions/drone/camera/calibrated'
import { cameraRequest } from '../../resources/functions/drone/camera/client'
import { createSensorPipeline } from '../../resources/functions/drone/sensors/pipeline'
import { createSensorReplay } from '../../resources/functions/drone/sensors/replay'
import { exampleVisionCalibration, exampleVisionValidation } from '../../resources/functions/drone/vision/fixtures'
import { runX500Doctor } from '../../resources/functions/drone/x500/doctor'
import { resetX500ReadinessCache, x500ReadinessAsyncResponse } from '../../resources/functions/drone/x500/http'
import { formatPiSystemdUnit, formatX500UdevRules } from '../../resources/functions/drone/x500/px4-profile'
import { identifyFlightControllerUsb, parseModemManagerStatus } from '../../resources/functions/drone/x500/usb'
import sensorFixture from '../fixtures/sensors/bench-v1.json'

describe('Wave 8 Chunk 4: camera, sensors pipeline/replay and X500/Pi 5 tooling', () => {
  test('W8-4.3: projectBodyPoint enforces exclusive raster bounds matching projectBodyPointVisible', () => {
    const lens = exampleVisionCalibration()
    const samples = exampleVisionValidation()
    const camera = createCalibratedCamera(lens, samples)
    // Right/bottom outer edge ray projected at valid depth
    const edgeRay = camera.opticalRay([lens.output.width, lens.output.height])
    const midDepth = (camera.report.minDepthM + camera.report.maxDepthM) / 2
    const bodyPt = camera.bodyPoint([lens.output.width, lens.output.height], midDepth)
    expect(edgeRay[2]).toBe(1)
    expect(camera.projectBodyPointVisible(bodyPt[0], bodyPt[1], bodyPt[2])).toBe(false)
    expect(camera.projectBodyPoint(bodyPt)).toBeNull()
  })

  test('W8-4.4: cameraRequest rejects non-JPEG data URLs and non-string enum fields', async () => {
    const origFetch = globalThis.fetch
    try {
      globalThis.fetch = (async () => Response.json({
        source: 'replay',
        status: 'running',
        sessionId: 'abc',
        error: null,
        image: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
        physicalFlightEnabled: false,
        tracking: { state: 'idle', reason: 'ok', candidates: [], confirmed: false },
      })) as unknown as typeof fetch
      await expect(cameraRequest('a'.repeat(32))).rejects.toThrow('Invalid camera response')
    }
    finally {
      globalThis.fetch = origFetch
    }
  })

  test('W8-4.5 & W8-4.6: failed reanchor does not poison lastNow and replay advances cursor before onUpdate throw', () => {
    const pipeline = createSensorPipeline({
      anchor: { bootId: 1n, boardUs: 1_000_000n, localMs: 1000, uncertaintyUs: 500, driftPpm: 100, source: 'handshake' },
    })
    // Rejected reanchor at nowMs=2000 (wrong source) must not advance lastNow to 2000
    expect(() => pipeline.reanchor({
      bootId: 1n,
      boardUs: 2_000_000n,
      localMs: 1995,
      uncertaintyUs: 500,
      driftPpm: 100,
      source: 'fixture',
    }, 2000)).toThrow(RangeError)
    // Snapshot at 1500 still succeeds without clock-discontinuity
    expect(pipeline.snapshot(1500).nowMs).toBe(1500)

    let calls = 0
    const replay = createSensorReplay(sensorFixture, {
      onUpdate() {
        calls++
        if (calls === 1) throw new Error('observer boom')
      },
    })
    expect(() => replay.advanceTo(200)).toThrow('observer boom')
    // Next advanceTo continues cleanly without clock discontinuity
    expect(() => replay.advanceTo(250)).not.toThrow()
  })

  test('W8-4.8, W8-4.9, W8-4.10, W8-4.11 & W8-4.14: ModemManager parser, config.txt sections, udev VID rules, systemd workdir, STM32 VCP driver', () => {
    expect(parseModemManagerStatus('activating\n', false)).toBe(true)
    expect(parseModemManagerStatus('deactivating\n', true)).toBe(false)
    expect(parseModemManagerStatus('', true)).toBe(true)

    // STM32 VCP product string disambiguation
    expect(identifyFlightControllerUsb('0483', '5740', 'ArduPilot ChibiOS')?.suggestedDriver).toBe('ardupilot')
    expect(identifyFlightControllerUsb('0483', '5740', 'Betaflight F4')?.suggestedDriver).toBeNull()
    expect(identifyFlightControllerUsb('0483', '5740', 'Holybro Pixhawk6C')?.suggestedDriver).toBe('px4')

    // Systemd workdir rewrites ~/ to %h/ and rejects whitespace
    expect(formatPiSystemdUnit({ workdir: '~/my%drone' })).toContain('WorkingDirectory=%h/my%%drone')
    expect(formatPiSystemdUnit({ workdir: '~' })).toContain('WorkingDirectory=~')
    expect(() => formatPiSystemdUnit({ workdir: ' /home/pi/drone' })).toThrow(RangeError)

    // config.txt: [pi4] camera_auto_detect=0 ignored on Pi 5, [pi5] camera_auto_detect=1 overrides earlier 0
    const doctor = runX500Doctor({
      probes: {
        platform: 'linux',
        arch: 'arm64',
        kernel: '6.12.0',
        bunVersion: '1.4.4',
        uid: 1000,
        hostname: 'pi5',
        readText: (p) => {
          if (p === '/proc/device-tree/model') return 'Raspberry Pi 5 Model B Rev 1.0'
          if (p === '/boot/firmware/config.txt') return 'camera_auto_detect=0\n[pi4]\ncamera_auto_detect=0\n[pi5]\ncamera_auto_detect=1\n'
          if (p === '/etc/udev/rules.d/99-drone-pixhawk.rules') return formatX500UdevRules()
          return null
        },
        readBytes: () => null,
        fileExists: () => false,
        runCommand: () => ({ ok: true, stdout: 'ok\n', stderr: '' }),
        envInspection: () => ({ envPath: '/home/pi/.env', exists: true, hasAppKey: true, hasCameraToken: true, cameraTokenLength: 64, cameraTokenValid: true, port: '3000', apiPort: '3008', permissionsOk: true, modeOctal: '0600' }),
        usbDiscovery: () => ({
          kind: 'x500-usb-discovery-v1',
          platform: 'linux',
          supported: true,
          devices: [],
          controllers: [],
          usbUartAdapters: [],
          uniqueController: null,
          ambiguous: false,
          duplicateSerialZero: false,
          modemManagerActive: true,
          dialoutMember: true,
          warnings: [],
        }),
        groups: () => ['pi', 'dialout', 'video'],
        cameraPython: '/usr/bin/python3',
      },
    })
    expect(doctor.checks.find(c => c.id === 'camera-boot-config')).toBeUndefined()
    expect(doctor.checks.find(c => c.id === 'usb-modemmanager')?.status).toBe('pass')
  })

  test('W8-4.15: x500ReadinessAsyncResponse refreshes cache if clock regresses behind cachedAtMs', async () => {
    const prevToken = process.env.DRONE_CAMERA_TOKEN
    process.env.DRONE_CAMERA_TOKEN = 'x'.repeat(32)
    resetX500ReadinessCache()
    try {
      let probes = 0
      let now = 1000
      const req = { url: 'http://localhost/api/x500/readiness', headers: new Headers({ Authorization: `Bearer ${'x'.repeat(32)}` }) }
      const probe = async () => {
        probes++
        return runX500Doctor({
          probes: {
            platform: 'darwin',
            arch: 'arm64',
            kernel: '24.0.0',
            bunVersion: '1.4.4',
            uid: 501,
            hostname: 'mac',
            readText: () => null,
            readBytes: () => null,
            fileExists: () => false,
            runCommand: () => ({ ok: false, stdout: '', stderr: '' }),
            envInspection: () => ({ envPath: '/tmp/.env', exists: true, hasAppKey: true, hasCameraToken: true, cameraTokenLength: 32, cameraTokenValid: true, port: '3000', apiPort: '3008', permissionsOk: true, modeOctal: '0600' }),
            usbDiscovery: () => ({ kind: 'x500-usb-discovery-v1', platform: 'darwin', supported: false, devices: [], controllers: [], usbUartAdapters: [], uniqueController: null, ambiguous: false, duplicateSerialZero: false, modemManagerActive: null, dialoutMember: null, warnings: [] }),
            groups: () => null,
            cameraPython: '/usr/bin/python3',
          },
        })
      }
      await x500ReadinessAsyncResponse(req, { probe, now: () => now })
      expect(probes).toBe(1)
      now = 500 // regressed behind cachedAtMs=1000
      await x500ReadinessAsyncResponse(req, { probe, now: () => now })
      expect(probes).toBe(2)
    }
    finally {
      resetX500ReadinessCache()
      if (prevToken === undefined) delete process.env.DRONE_CAMERA_TOKEN
      else process.env.DRONE_CAMERA_TOKEN = prevToken
    }
  })
})
