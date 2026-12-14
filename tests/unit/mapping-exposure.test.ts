import { expect, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decode } from 'ts-images'
import { createRigidBody } from '../../resources/functions/drone/controls/physics'
import { renderSurveyImage, surveyWorldColour } from '../../resources/functions/drone/mapping/camera'
import { exposureModel, exposurePose } from '../../resources/functions/drone/mapping/exposure'
import { writeSurveyDataset } from '../../resources/functions/drone/mapping/export'
import { exampleSurveyConfig } from '../../resources/functions/drone/mapping/fixtures'
import { createSurveyPlan } from '../../resources/functions/drone/mapping/planner'
import { validateSurveyDataset } from '../../resources/functions/drone/mapping/quality'
import { simulateSurvey } from '../../resources/functions/drone/mapping/runtime'

const plan = createSurveyPlan({ ...exampleSurveyConfig(), exposureTimeUs: 18000 })
const body = createRigidBody({ positionM: [0, 0, -1.5] }).snapshot()

test('static ground remains identical under simultaneous and rolling exposure integration', () => {
  const still = renderSurveyImage(plan, body)
  expect(renderSurveyImage(plan, body, 0)).toEqual(still)
  expect(renderSurveyImage(plan, body, 20000)).toEqual(still)
})

test('top and bottom rows follow independent nadir, translation and yaw calculations', () => {
  const moving = { ...body, velocityMps: [3, -1, 0] as [number, number, number], angularRateRadS: [0, 0, 4] as [number, number, number] }
  const rolling = renderSurveyImage(plan, moving, 20000), global = renderSurveyImage(plan, moving, 0)
  expect(rolling).not.toEqual(global)
  expect(global).not.toEqual(renderSurveyImage(plan, moving))
  for (const y of [0, 71]) {
    for (const x of [3, 25, 75, 95]) {
      // Fixture focal length 60 output pixels, radial k1 = .04, camera 4 cm below the origin.
      const u = (x + .5 - 48) / 60, v = (y + .5 - 36) / 60
      let factor = 1
      for (let k = 0; k < 16; k++) factor = 1 + .04 * (u * u + v * v) / (factor * factor)
      const n = 1.46 * v / factor, e = -1.46 * u / factor
      const colours: [number, number, number][] = []
      for (let ms = -8; ms <= 8; ms += 2) {
        const t = (ms + (y ? 10 : -10)) / 1000
        const c = Math.cos(4 * t), s = Math.sin(4 * t)
        colours.push(surveyWorldColour(3 * t + c * n - s * e, -t + s * n + c * e))
      }
      const rgb = [0, 1, 2].map(i => Math.round(colours.reduce((sum, pixel) => sum + pixel[i]!, 0) / 9))
      const at = (y * 96 + x) * 4
      expect([...rolling.slice(at, at + 4)]).toEqual([...rgb, 255])
    }
  }
})

test('rotation carries an off-axis optical centre in tilted body axes', () => {
  const tilted = { ...body, quaternionWxyz: [Math.SQRT1_2, Math.SQRT1_2, 0, 0] as [number, number, number, number] }
  tilted.angularRateRadS = [0, 0, Math.PI]
  const pose = exposurePose(tilted, [.1, 0, 0], .5)
  expect(pose.origin[0]).toBeCloseTo(0, 10)
  expect(pose.origin[1]).toBeCloseTo(0, 10)
  expect(pose.origin[2]).toBeCloseTo(-1.4, 10)
})

test('reject timing outside trigger and ACK windows, and unsupported camera adapters', () => {
  for (const readout of [NaN, -1, .5, 22001, Infinity]) expect(() => exposureModel(plan, readout)).toThrow()
  expect(exposureModel(plan, 22000).spanUs).toBe(40000)
  const fast = { ...plan, config: { ...plan.config, minTriggerIntervalMs: 20 } }
  expect(() => exposureModel(fast, 2001)).toThrow()
  expect(() => simulateSurvey({ cameraFactory: () => { throw new Error('called') }, readoutUs: 0 })).toThrow('owned survey renderer')
})

test('integrated run exports the exact raster and rejects mixed timing, early ACK and missing metadata', async () => {
  const run = simulateSurvey({ readoutUs: 12000, seconds: 25 })
  expect(run.version).toBe(2)
  const first = run.captures[0]!
  expect(first.readoutUs).toBe(12000)
  const root = await mkdtemp(join(tmpdir(), 'integrated-survey-'))
  try {
    const output = await writeSurveyDataset(join(root, 'dataset'), run)
    const manifest = JSON.parse(await readFile(output.manifest, 'utf8'))
    const report = JSON.parse(await readFile(output.quality, 'utf8'))
    expect(report.renderer).toEqual(manifest.renderer)
    expect(manifest.renderer).toMatchObject({ rollingShutterModeled: true, readoutUs: 12000, samplesPerPixel: 9, spanUs: 13000 })
    expect(manifest.images[0].readoutUs).toBe(12000)
    const image = await decode(await readFile(join(output.directory, 'images', first.filename)))
    expect(Array.from(image.data)).toEqual(Array.from(first.rgba))
    expect(() => validateSurveyDataset({ ...run, readoutUs: 2000 })).toThrow()
    expect(() => validateSurveyDataset({ ...run, version: 1 })).toThrow()
    first.acknowledgedAtMs = first.capturedAtMs + 5
    expect(() => validateSurveyDataset(run)).toThrow('exposure interval')
    first.acknowledgedAtMs = first.capturedAtMs + 20
    delete first.readoutUs
    expect(() => validateSurveyDataset(run)).toThrow()
  }
  finally { await rm(root, { recursive: true, force: true }) }
}, 30000)
