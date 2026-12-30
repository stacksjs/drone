import { describe, expect, test } from 'bun:test'
import { createCameraCommandLink, frameToTimecode, timecodeToFrame } from '../../resources/functions/drone/cinema/camera-commands'
import { cameraLinkScenario, runCameraLink } from '../fixtures/cinema/camera-link'

describe('camera commands, clock mapping and timecode', () => {
  test('SMPTE timecode, including 29.97 drop-frame', () => {
    expect(frameToTimecode(90000, 25)).toBe('01:00:00:00')
    expect(frameToTimecode(1799, '29.97df')).toBe('00:00:59;29')
    // Frames 00 and 01 are skipped at each minute except every tenth.
    expect(frameToTimecode(1800, '29.97df')).toBe('00:01:00;02')
    expect(frameToTimecode(17982, '29.97df')).toBe('00:10:00;00')
    expect(frameToTimecode(107892, '29.97df')).toBe('01:00:00;00')
    for (const frame of [0, 1, 1799, 1800, 1801, 17981, 17982, 107891, 107892, 2589407]) expect(timecodeToFrame(frameToTimecode(frame, '29.97df'), '29.97df')).toBe(frame)
    for (const frame of [0, 23, 24, 86399, 86400]) expect(timecodeToFrame(frameToTimecode(frame, 24), 24)).toBe(frame)
    expect(() => timecodeToFrame('00:01:00;00', '29.97df')).toThrow('Invalid timecode')
    expect(() => timecodeToFrame('00:00:10:25', 25)).toThrow('Invalid timecode')
    expect(() => timecodeToFrame('00:00:10;05', 25)).toThrow('Invalid timecode')
    expect(() => frameToTimecode(-1, 25)).toThrow('Invalid frame count')
  })

  test('resends on the same sequence, drops duplicates and leaves an exhausted command unconfirmed', () => {
    const link = createCameraCommandLink()
    const still = link.send('trigger-still', 0)
    expect(link.tick(149)).toEqual([])
    expect(link.tick(150).map(r => [r.sequence, r.attempts])).toEqual([[still.sequence, [0, 150]]])
    expect(link.acknowledge({ sequence: still.sequence, cameraClockUs: 5_000_000, captureTimecode: '00:00:01;00' }, 190)).toBe('accepted')
    expect(link.acknowledge({ sequence: still.sequence, cameraClockUs: 5_000_000 }, 200)).toBe('duplicate')
    expect(link.acknowledge({ sequence: 99, cameraClockUs: 1 }, 200)).toBe('unknown')
    const record = link.records()[0]!
    expect([record.state, record.roundTripMs, record.captureTimecode]).toEqual(['acknowledged', 40, '00:00:01;00'])
    // A retransmitted round trip is ambiguous and does not feed the clock map.
    expect(link.clockMap()).toBeNull()
    const lost = link.send('stop-recording', 300)
    for (const at of [450, 600, 750, 900]) link.tick(at)
    expect(link.records().find(r => r.sequence === lost.sequence)!.state).toBe('unconfirmed')
    expect(link.acknowledge({ sequence: lost.sequence, cameraClockUs: 1 }, 950)).toBe('late')
    expect(() => link.tick(100)).toThrow('must not go backwards')
  })

  test('maps camera capture times to the vehicle clock within the stated uncertainty over a lossy link', () => {
    let mapped = 0, stillsTakenUnconfirmed = 0
    for (let seed = 1; seed <= 10; seed++) {
      const run = runCameraLink(seed)
      // Twenty seconds of jittery round trips cannot resolve a 40 ppm drift, so only the offset is fitted.
      expect(run.clock!.rate).toBe(1)
      for (const capture of run.captures) {
        if (capture.errorMs === null) { stillsTakenUnconfirmed++; continue }
        mapped++
        expect(Math.abs(capture.errorMs)).toBeLessThanOrEqual(capture.uncertaintyMs!)
        expect(capture.uncertaintyMs!).toBeLessThan(20)
      }
    }
    expect(mapped).toBeGreaterThan(80)
    // Some stills were taken although their acknowledgements never arrived: unconfirmed, not failed.
    expect(stillsTakenUnconfirmed).toBeGreaterThan(0)
  })

  test('fits clock drift once the round trips span a minute', () => {
    const run = runCameraLink(3, { ...cameraLinkScenario, shotS: 120 })
    expect(Math.abs(run.clock!.rate - 1 - cameraLinkScenario.driftPpm * 1e-6)).toBeLessThan(1e-4)
    for (const capture of run.captures) if (capture.errorMs !== null) expect(Math.abs(capture.errorMs)).toBeLessThanOrEqual(capture.uncertaintyMs!)
  })
})

test('a mapped time stays inside its uncertainty long after the round trips it rests on', () => {
  const link = createCameraCommandLink(), camera = (ms: number) => Math.round((ms * (1 + 40e-6) + 123) * 1000)
  const sync = (atMs: number, halfMs: number) => { const { sequence } = link.send('time-sync', atMs); link.acknowledge({ sequence, cameraClockUs: camera(atMs + halfMs) }, atMs + 2 * halfMs) }
  // Fast round trips early on, slow ones later: the best samples are the oldest ones.
  for (let s = 0; s < 250; s++) {
    sync(s * 1000, s < 50 ? 4 : 15)
    if (!s) continue
    for (const atMs of [s * 1000 + 100, s * 1000 + 60_000]) {
      const mapped = link.vehicleTimeOf(camera(atMs))!
      expect(Math.abs(mapped.vehicleMs - atMs)).toBeLessThanOrEqual(mapped.uncertaintyMs)
      expect(mapped.uncertaintyMs).toBeLessThan(60)
    }
  }
})
