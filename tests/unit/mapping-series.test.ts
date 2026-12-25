import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decode, encode } from 'ts-images'
import { compareBenchSeries } from '../../resources/functions/drone/mapping/bench-series'
import { createSurveyCampaign } from '../../resources/functions/drone/mapping/planner'
import { pestHash } from '../../resources/functions/drone/agriculture/pests'
import { registerRgbCampaign, traceRgbPixel } from '../../resources/functions/drone/mapping/registered-rgb'
import { seriesWorksheet } from '../../resources/functions/drone/mapping/series-registration'
import { createPayloadCaptureSession } from '../../resources/functions/drone/payloads/capture'
import { createPayloadPoseTimeline } from '../../resources/functions/drone/payloads/pose'
import { prepareStillCorrection } from '../../resources/functions/drone/payloads/rectify'
import { captureStillSeries } from '../../resources/functions/drone/payloads/series'
import { exampleVisionCalibration, exampleVisionValidation } from '../../resources/functions/drone/vision/fixtures'

test('the registration worksheet binds each corrected JPEG to explicit UTC and surveyed points', async () => {
  const root = await mkdtemp(join(tmpdir(), 'camera-series-'))
  try {
    const calibration = { ...exampleVisionCalibration(), modeId: 'imx500-rgb888-640x480-15', evidence: 'declared-bench' }
    const correction = prepareStillCorrection(JSON.stringify({ calibration, heldOut: exampleVisionValidation() }))
    const jpeg = new Uint8Array(await readFile('tests/fixtures/camera/green.jpg'))
    const descriptor = { version: 1 as const, width: 640, height: 480, deviceId: calibration.cameraId,
      sessionId: 'session', bootId: 'boot', maxImageBytes: jpeg.length, physicalFlightEnabled: false as const,
      cameraExtrinsicsCalibrated: false as const, sensorTimingCalibrated: false as const,
      evidence: 'hardware' as const, driver: 'pi-ai-camera' as const }
    const session = createPayloadCaptureSession({ poses: createPayloadPoseTimeline(), adapter: {
      describe: () => descriptor, close() {},
      async capture(command) {
        return { ...command, ...descriptor, capturedAtMs: performance.now(), acknowledgedAtMs: performance.now(),
          clockUncertaintyMs: 1, timestampReference: 'sensor-first-row', jpeg, exposureTimeUs: 750 }
      },
    } })
    const series = join(root, 'session'), route = 'examples/pests/route.json'
    const captured = await captureStillSeries(session, correction, series, { profile: 'imx500-series-v1', perSeriesMiB: 9, maxCycleMs: 10000 }, 2)
    const result = spawnSync('./buddy', ['mapping:series', route, series, captured.manifestSha256], { encoding: 'utf8' })
    expect(result.status).toBe(0)
    const sheet = JSON.parse(result.stdout)
    const segment = sheet.visits[0].series[0], frames = segment.frames
    expect(frames[0]).toMatchObject({ requestId: 'session:1', registration: null, exposureUtcMs: null })
    const maps = join(root, 'maps'), file = join(root, 'worksheet.json')
    async function submit(value: unknown) {
      await writeFile(file, JSON.stringify(value))
      return registerRgbCampaign(route, file, maps)
    }
    await expect(submit(sheet)).rejects.toThrow()
    Object.assign(sheet, { geometry: 'declared-flat-undistorted', independence: 'declared-held-out', toleranceMm: 20, maxVisitSpanMs: 10000 })
    const index = JSON.parse(await readFile(captured.manifest, 'utf8'))
    function mark(x: number, y: number) {
      return { id: 'p-' + x + '-' + y, eastMm: 500000000 + 1000 * x, northMm: 4100000000 - 1000 * y,
        x: 80 + 40 * x, y: 80 + 40 * y, boundMm: 2 }
    }
    for (const [i, frame] of frames.entries()) {
      frame.exposureUtcMs = 1796000000000 + Math.round(index.frames[i].capturedAtMs)
      frame.registration = { control: [mark(0, 0), mark(12, 0), mark(12, 8), mark(0, 8)],
        checks: [mark(2, 2), mark(10, 2), mark(6, 6)] }
    }
    for (const change of [{ requestId: 'session:1' }, { frameSha256: frames[0].frameSha256 }, { exposureUtcMs: null },
      { exposureUtcMs: frames[1].exposureUtcMs + 50 }, { exposureUtcMs: frames[0].exposureUtcMs }, { registration: null }]) {
      const bad = structuredClone(sheet)
      Object.assign(bad.visits[0].series[0].frames[1], change)
      await expect(submit(bad)).rejects.toThrow()
    }
    const alias = join(root, 'alias')
    await symlink(series, alias)
    await expect(seriesWorksheet(route, alias, captured.manifestSha256)).rejects.toThrow()
    await expect(seriesWorksheet(route, series, '0'.repeat(64))).rejects.toThrow()
    const bad = structuredClone(sheet)
    bad.visits[0].series.push(segment)
    await expect(submit(bad)).rejects.toThrow()
    const accepted = await submit(sheet)
    expect(accepted).toMatchObject({ images: 2, unknownPixels: 0, physicalAccuracyVerified: false })
    const stored = JSON.parse(await readFile(join(maps, 'images/campaign.json'), 'utf8'))
    expect(stored.visits[0].triggers[1].origin.frameSha256).toBe(index.frames[1].manifestSha256)
    // Use the exact same camera sessions with independent, unordered CSV inputs.
    const cli = (mode: string) => spawnSync('./buddy', ['mapping:series', route, series, captured.manifestSha256, mode], { encoding: 'utf8' })
    const catalog = cli('--catalog')
    expect(catalog.status).toBe(0)
    const list = catalog.stdout.trim().split('\n')
    expect(list[0]).toBe('requestId,imageSha256,photo')
    expect(list).toHaveLength(3)
    const brief = cli('--bulk')
    expect(brief.status).toBe(0)
    const form = JSON.parse(brief.stdout)
    expect(form.profile).toBe('imx500-field-log-v1')
    expect(form.visits[0].series[0].frames).toBeUndefined()
    Object.assign(form, { geometry: sheet.geometry, independence: sheet.independence, toleranceMm: 20, maxVisitSpanMs: 10000 })
    const ground = new Set<string>(), marks = [], times = []
    for (const [i, frame] of frames.entries()) {
      const [request, hash, photo] = list[i + 1]!.split(',')
      expect(request).toBe(frame.requestId)
      expect(hash).toBe(pestHash(await readFile(join(root, photo!))))
      times.push([request, frame.exposureUtcMs].join(','))
      for (const role of ['control', 'checks']) for (const p of frame.registration[role]) {
        ground.add([p.id, role === 'control' ? 'control' : 'check', 'EPSG:32611', p.eastMm, p.northMm, p.boundMm].join(','))
        marks.push([request, hash, p.id, p.x, p.y].join(','))
      }
    }
    await writeFile(file, JSON.stringify(form))
    await writeFile(join(root, 'exposures.csv'), ['requestId,exposureUtcMs', ...times.reverse()].join('\n'))
    await writeFile(join(root, 'ground.csv'), ['pointId,role,crs,eastMm,northMm,boundMm', ...ground].join('\n'))
    const markFile = join(root, 'marks.csv'), bulk = join(root, 'bulk')
    const text = ['requestId,imageSha256,pointId,x,y', ...marks.reverse()].join('\r\n')
    await writeFile(markFile, text + '\r\n' + marks[0])
    await expect(registerRgbCampaign(route, file, bulk)).rejects.toThrow('marks.csv row 16')
    await writeFile(markFile, text)
    expect((await registerRgbCampaign(route, file, bulk)).manifestSha256).toBe(accepted.manifestSha256)
    // Replacing the corrected file and updating every unsigned digest
    // still fails because the original JPEG cannot reproduce that PNG.
    const folder = join(series, 'frame-001')
    const manifest = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8'))
    const png = await readFile(join(folder, 'image.png'))
    const oldBytes = (await readFile(join(folder, 'manifest.json'))).length
    async function rewriteIndex(updated: string, replacement: Uint8Array) {
      const updatedIndex = structuredClone(index)
      await writeFile(join(folder, 'image.png'), replacement)
      await writeFile(join(folder, 'manifest.json'), updated)
      updatedIndex.frames[0].manifestSha256 = pestHash(updated)
      const delta = replacement.length - png.length + Buffer.byteLength(updated) - oldBytes
      updatedIndex.frames[0].bytes += delta
      updatedIndex.frameTotal += delta
      const changed = JSON.stringify(updatedIndex)
      await writeFile(captured.manifest, changed)
      return pestHash(changed)
    }
    // macOS and Linux differed by a single rounding step on the same JPEG.
    const alternate = structuredClone(manifest)
    alternate.report.maxErrorM *= 1 + Number.EPSILON
    const neighbor = await rewriteIndex(JSON.stringify(alternate) + '\n', png)
    expect((await seriesWorksheet(route, series, neighbor)).visits).toHaveLength(1)
    alternate.report.maxErrorM += 0.001
    const inconsistent = await rewriteIndex(JSON.stringify(alternate) + '\n', png)
    await expect(seriesWorksheet(route, series, inconsistent)).rejects.toThrow()
    const edited = await decode(png)
    edited.data[4 * (240 * 640 + 320)]! ^= 1
    const replacement = Buffer.from(await encode(edited, 'png'))
    manifest.imageSha256 = pestHash(replacement)
    const changed = await rewriteIndex(JSON.stringify(manifest) + '\n', replacement)
    // The ordinary timing check accepts the internally consistent index.
    const campaign = createSurveyCampaign(JSON.parse(await readFile('examples/survey-74wh.json', 'utf8')),
      JSON.parse(await readFile('examples/survey-series.json', 'utf8')))
    expect((await compareBenchSeries(campaign, series, changed)).count).toBe(2)
    await expect(seriesWorksheet(route, series, changed)).rejects.toThrow()
    await rename(series, join(root, 'offline'))
    const trace = await traceRgbPixel(maps, accepted.manifestSha256, 'visit-0', 12, 10)
    expect(trace.point.photo?.origin).toMatchObject({ requestId: 'session:1', indexSha256: captured.manifestSha256 })
    expect(trace.point.photo?.capturedAtMs).toBe(frames[0].exposureUtcMs)
  }
  finally { await rm(root, { recursive: true, force: true }) }
}, 60000)
