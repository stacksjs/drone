import { describe, expect, it } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAntennaTracker } from '../../resources/functions/drone/antenna/tracker'
import { createOpenFarmingClient, droneKey } from '../../resources/functions/drone/openfarming/client'
import { readRecording, startFlightRecording } from '../../resources/functions/drone/openfarming/recorder'

describe('Wave 8 Chunk 11: OpenFarming, antenna tracker, CLI and config hardening', () => {
  it('W8-11.1: OpenFarming client enforces 64 KiB response bound and droneKey rejects group/world readable files', async () => {
    const oversized = new Uint8Array(70 * 1024).fill(0x61)
    const client = createOpenFarmingClient({
      url: 'http://127.0.0.1:9999',
      key: 'a'.repeat(40),
      fetch: (async () => new Response(oversized, { status: 200 })) as unknown as typeof fetch,
    })
    const res = await client.checkIn({ serial: 's1', model: 'm1', payload: 'rgb', state: 'docked', batteryPercent: 90 })
    expect(res.status).toBe(200)
    expect(res.body).toBeNull()

    const root = mkdtempSync(join(tmpdir(), 'wave8-key-'))
    try {
      const keyPath = join(root, 'drone.key')
      const created = droneKey(keyPath)
      expect(created.length).toBeGreaterThanOrEqual(32)
      chmodSync(keyPath, 0o644)
      expect(() => droneKey(keyPath)).toThrow(/permissions/)
    }
    finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('W8-11.2: OpenFarming recorder rejects missionId <= 0 and mismatched flight-<id> directory names', () => {
    const root = mkdtempSync(join(tmpdir(), 'wave8-rec-'))
    try {
      const badDir = join(root, 'flight-7')
      mkdirSync(badDir, { mode: 0o700 })
      writeFileSync(join(badDir, 'flight.json'), JSON.stringify({ version: 1, missionId: 0, startedAt: new Date().toISOString() }))
      expect(() => readRecording(badDir)).toThrow('Unreadable flight recording')

      writeFileSync(join(badDir, 'flight.json'), JSON.stringify({ version: 1, missionId: 8, startedAt: new Date().toISOString() }))
      expect(() => readRecording(badDir)).toThrow('does not match metadata missionId')

      const rec = startFlightRecording({
        root,
        missionId: 9,
        origin: { latitudeDeg: 37, longitudeDeg: -122, ellipsoidHeightM: 10 },
      })
      rec.finish()
      expect(readRecording(rec.directory).missionId).toBe(9)
    }
    finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('W8-11.3: antenna tracker rejects regressing link.capturedAtMs as replay', () => {
    let now = 1000
    const tracker = createAntennaTracker({
      origin: { latitudeDeg: 37, longitudeDeg: -122, ellipsoidHeightM: 10 },
      calibration: { id: 'cal-1', panZeroTrueNorthDeg: 0, tiltZeroElevationDeg: 0, surveyAccuracyM: 0.1 },
      clockDomainId: 'mono',
      panMinDeg: -180, panMaxDeg: 180, tiltMinDeg: 0, tiltMaxDeg: 90,
      cableNeutralPanDeg: 0, maxCableTwistDeg: 360, initialPanDeg: 0, initialTiltDeg: 10,
      maxRateDegPerSecond: 60, maxAccelerationDegPerSecond2: 120,
      maxFixAgeMs: 500, maxClockUncertaintyMs: 10, maxTickGapMs: 100,
      maxPositionAccuracyM: 5, maxPointingUncertaintyDeg: 5, maxRangeM: 5000,
      minSnrDb: 5, maxPacketLossFraction: 0.2,
    }, () => now)
    expect(tracker.selectTarget({ targetId: 't1', telemetrySessionId: 's1' })).toBe(true)
    const sample = (seq: number, cap: number, linkCap: number) => ({
      targetId: 't1', telemetrySessionId: 's1', sequence: seq, clockDomainId: 'mono',
      capturedAtMs: cap, clockUncertaintyMs: 1,
      position: { latitudeDeg: 37.001, longitudeDeg: -122, ellipsoidHeightM: 60 },
      horizontalAccuracyM: 1, verticalAccuracyM: 1,
      link: { capturedAtMs: linkCap, rssiDbm: -70, snrDb: 20, packetLossFraction: 0 },
    })
    expect(tracker.ingest(sample(1, 990, 990)).accepted).toBe(true)
    now = 1020
    const regressed = tracker.ingest(sample(2, 1010, 980))
    expect(regressed.accepted).toBe(false)
    expect(regressed.reason).toBe('replay')
  })
})
