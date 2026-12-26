import { describe, expect, test } from 'bun:test'
import { piSeriesMonitorAsync } from '../../resources/functions/drone/agriculture/pi-health'
import { scoreFlatSurvey } from '../../resources/functions/drone/mapping/colmap-fixture'
import { photoModel } from '../../resources/functions/drone/mapping/photo-marks'
import { captureSurfaceBytes } from '../../resources/functions/drone/volumes/bytes'

describe('Wave 7 Chunk 8 Pi 5 memory and throughput hardening', () => {
  test('scoreFlatSurvey handles indented comments, rejects hex literals and out-of-range RGB', () => {
    const valid = [
      '  # indented comment',
      '1 0.1 0.2 0.05 128 64 255 0.5 1 0 2 1',
    ].join('\n')
    const score = scoreFlatSurvey(valid, new Set([1, 2]))
    expect(score.points).toBe(1)

    const hexLine = '0x1 0.1 0.2 0.05 128 64 255 0.5 1 0 2 1'
    expect(() => scoreFlatSurvey(hexLine, new Set([1, 2]))).toThrow(/Invalid sparse point/)

    const badRgb = '1 0.1 0.2 0.05 256 64 0 0.5 1 0 2 1'
    expect(() => scoreFlatSurvey(badRgb, new Set([1, 2]))).toThrow(/Invalid sparse point/)
  })

  test('photoModel streams images.txt skipping large odd POINTS2D lines', () => {
    const cameras = '1 SIMPLE_RADIAL 640 480 500 320 240 0\n'
    const bigOdd = '10 20 -1 '.repeat(400)
    const images = [
      '# header',
      '1 1 0 0 0 0 0 0 1 img1.jpg',
      bigOdd,
      '2 1 0 0 0 1 0 0 1 img2.jpg',
      bigOdd,
      '3 1 0 0 0 2 0 0 1 img3.jpg',
      bigOdd,
      '',
    ].join('\n')
    const model = photoModel(cameras, images)
    expect(model.poses.size).toBe(3)
    expect(model.poses.has('img3.jpg')).toBe(true)
  })

  test('captureSurfaceBytes supports zero-copy owned mode while copying by default', () => {
    const source = new Uint8Array(16)
    source[0] = 42
    const copied = captureSurfaceBytes(source)
    expect(copied).not.toBe(source)
    expect(copied[0]).toBe(42)
    const owned = captureSurfaceBytes(source, true)
    expect(owned).toBe(source)
  })

  test('piSeriesMonitorAsync enforces uniform memory presence and records async readings', async () => {
    let i = 0
    const monitor = piSeriesMonitorAsync('Raspberry Pi 5 Model B Rev 1.0', async () => ({
      mask: 0, active: [], historical: [], unknownBits: 0, externalVolts: 5.08, socCelsius: 49.5,
      memory: { totalKiB: 8000000, availableKiB: 6000000 - i * 1000, swapTotalKiB: 0, swapFreeKiB: 0, cmaTotalKiB: null, cmaFreeKiB: null },
    }) as any, () => ++i * 50)
    await monitor.sample(0)
    await monitor.sample(1)
    await monitor.sample(2)
    const summary = monitor.finish(2)
    expect(summary.kind).toBe('pi5-series-snapshots-v2')
    expect(summary.samples).toHaveLength(3)
  })
})
