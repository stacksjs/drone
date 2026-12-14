import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decode } from 'ts-images'
import { replaySurveyCamera } from '../../resources/functions/drone/drivers/survey-replay'
import { geodeticToNed } from '../../resources/functions/drone/estimation/frames'
import { exportSurveyReplay } from '../../scripts/replay-survey-camera'

const source = await Bun.file(new URL('../../docs/arducopter-sitl-survey-pass.json', import.meta.url)).text()
const run = JSON.parse(source)
const trace: number[][] = run.observations.trace
const hash = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')

test('retained pass replays into decodable scoped PNGs with optical centres tied to the recorded frames', async () => {
  const root = await mkdtemp(join(tmpdir(), 'survey-replay-'))
  try {
    const output = await exportSurveyReplay(join(root, 'dataset'))
    const manifest = JSON.parse(await readFile(output.manifest, 'utf8'))
    expect(manifest.sourceSha256).toBe(hash(source))
    expect(manifest.hardwareValidated).toBe(false)
    expect(manifest.attitude).toBe('assumed-level-north')
    expect(trace.length).toBe(run.observations.samples)
    expect(output.images).toBeGreaterThanOrEqual(9)
    const pixels = new Set<string>()
    let lastEast = Infinity, lastTime = -Infinity
    for (const [index, photo] of manifest.images.entries()) {
      const frame = trace.find(row => row[0] === photo.frame)!
      expect(photo.sequence).toBe(index + 1)
      expect(photo.reference).toBe('lane-17')
      expect(photo.capturedAtMs).toBe(frame[1])
      expect(photo.acknowledgedAtMs - photo.capturedAtMs).toBe(20)
      expect(photo.capturedAtMs - lastTime).toBeGreaterThanOrEqual(200)
      expect(photo.positionM).toEqual(frame.slice(2))
      const [north, east, down] = geodeticToNed(photo.geodetic, manifest.origin)
      expect(north).toBeCloseTo(frame[2]!, 5)
      expect(east).toBeCloseTo(frame[3]!, 5)
      expect(down).toBeCloseTo(frame[4]! + 0.04, 5)
      expect(east).toBeLessThan(lastEast)
      if (index > 0) expect(lastEast - east).toBeLessThanOrEqual(manifest.captureSpacingM)
      lastEast = east
      lastTime = photo.capturedAtMs
      const bytes = await readFile(join(output.directory, photo.path))
      expect(hash(bytes)).toBe(photo.sha256)
      const image = await decode(bytes)
      expect([image.width, image.height]).toEqual([96, 72])
      pixels.add(hash(new Uint8Array(image.data)))
    }
    expect(pixels.size).toBe(output.images)
    await expect(exportSurveyReplay(output.directory)).rejects.toThrow()
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

test('replay refuses missed ACKs, mismatched references, duplicate frames and stale tracks', () => {
  for (const fault of ['loss', 'wrong-ack'] as const)
    expect(() => replaySurveyCamera(trace, fault)).toThrow('invalid simulated exposure')
  expect(() => replaySurveyCamera([trace[0]!, ...trace])).toThrow('Invalid recorded frame')
  expect(() => replaySurveyCamera([trace[0]!, ...trace.slice(10)])).toThrow('sample gap')
  expect(() => replaySurveyCamera(trace.slice(0, 50))).toThrow('Missing survey metre')
})

test('a complete metre log can still miss the required camera spacing', () => {
  const coarse = Array.from({ length: 25 }, (_, i) => [1 + i, 500 * i, 0, 12 - i, -12])
  expect(() => replaySurveyCamera(coarse)).toThrow('Insufficient forward overlap')
})
