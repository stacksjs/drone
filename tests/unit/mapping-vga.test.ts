import { expect, test } from 'bun:test'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decode } from 'ts-images'
import diagonalSettings from '../../examples/field-diagonal.json'
import settings from '../../examples/field-vga.json'
import { createRigidBody } from '../../resources/functions/drone/controls/physics'
import { createSurveyCamera, renderSurveyImage } from '../../resources/functions/drone/mapping/camera'
import { collectSurveyCampaign } from '../../resources/functions/drone/mapping/campaign-collection'
import { flightCaptureLimit, supportsSurveyRaster } from '../../resources/functions/drone/mapping/capture-limits'
import { importSurveyField } from '../../resources/functions/drone/mapping/field'
import { createSurveyCampaign, createSurveySortie } from '../../resources/functions/drone/mapping/planner'
import { simulateSurvey } from '../../resources/functions/drone/mapping/runtime'

const field = await Bun.file('examples/field-simulation.geojson').text()
const config = importSurveyField(settings, field)
const output = settings.calibration.output

test('a plan keeps the exact area that archived surveys recorded', () => {
  // Checking an archive plans again and compares digests, so the last digit counts.
  expect(createSurveyCampaign(config).areaM2).toBe(12.000136088233173)
})

test('VGA midpoint images preserve every calibrated ray across motion and acknowledge on the modeled clock', () => {
  const plan = createSurveySortie(config, 1)
  const camera = createSurveyCamera(plan)
  try {
    for (const sequence of [1, 2]) {
      const issuedAtMs = sequence * 1000
      const body = createRigidBody({ positionM: [sequence - 1, 0, -3] }).snapshot()
      camera.render(body, issuedAtMs)
      camera.request({ sessionId: 'vga', sequence, issuedAtMs, reference: 'fixed' })
      expect(camera.poll(issuedAtMs + 19)).toBeNull()
      const ack = camera.poll(issuedAtMs + 20)!
      expect(ack.sequence).toBe(sequence)
      expect(ack.rgba.length).toBe(640 * 480 * 4)
      expect(Buffer.from(ack.rgba).equals(Buffer.from(renderSurveyImage(plan, body)))).toBe(true)
      const center = (240 * 640 + 320) * 4
      expect(ack.rgba[center] === 240).toBe(sequence === 1)
      expect(camera.poll(issuedAtMs + 21)).toBeNull()
    }
  }
  finally { camera.close() }
}, 15000)

test('only the owned midpoint profile admits VGA and no extra pack can bypass the aggregate byte limit', () => {
  expect(flightCaptureLimit(output)).toBe(54)
  expect(flightCaptureLimit({ width: 96, height: 72 })).toBe(256)
  expect(supportsSurveyRaster(output, false)).toBe(false)
  expect(supportsSurveyRaster({ width: 641, height: 480 })).toBe(false)
  expect(supportsSurveyRaster({ width: 256, height: 256 }, false)).toBe(true)
  expect(() => simulateSurvey({ config, sortie: 1, readoutUs: 0 })).toThrow('supported raster')
  expect(() => simulateSurvey({ config, sortie: 1, cameraFactory: () => { throw new Error('called') } })).toThrow('supported raster')
  expect(() => createSurveyCampaign({ ...config, altitudeAglM: 2 })).toThrow('combined image budget')
  expect(createSurveyCampaign(config).flights[0]!.ownedSimulator.blockers).toEqual([])
})

test('the three-lane VGA campaign lands, retains every exposure and covers the sampled boundary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mapping-vga-'))
  try {
    const target = join(root, 'map')
    const report = await collectSurveyCampaign(config, 120, undefined, target)
    expect(report).toMatchObject({
      flightsCompleted: true, physicalFlightEnabled: false, physicalAccuracyVerified: false, captures: 36,
      map: { multiple: 4096, edge: { multiple: 128 } },
    })
    expect(report.flights[0]).toMatchObject({ reason: 'landed', boardNeutral: true, issues: [] })
    const manifest = JSON.parse(await readFile(join(target, 'flights/1.json'), 'utf8'))
    expect(manifest.images).toHaveLength(36)
    const hashes = new Set<string>()
    for (const image of manifest.images) {
      const png = await readFile(join(target, 'images', image.filename))
      const sha = createHash('sha256').update(png).digest('hex')
      expect(sha).toBe(image.sha256)
      hashes.add(sha)
      const raster = await decode(png)
      expect([raster.width, raster.height]).toEqual([640, 480])
    }
    expect(hashes.size).toBe(36)
  }
  finally { await rm(root, { recursive: true, force: true }) }
}, 60000)

test('even a full 54-image flight fails when the mission times out before landing', async () => {
  const report = await collectSurveyCampaign({ ...config, headingDeg: 45, altitudeAglM: 2.6 }, 120)
  expect(report).toMatchObject({ flightsCompleted: false, captures: 54 })
  expect(report.flights[0]).toMatchObject({ status: 'blocked', reason: 'task-timeout', boardNeutral: true })
}, 60000)

test('separate touchdown dwell is charged before choosing packs and cannot be overridden by a duration', () => {
  const diagonal = importSurveyField(diagonalSettings, field)
  const legacy = { ...config, headingDeg: 45, altitudeAglM: 2.6 }
  const old = createSurveyCampaign(legacy).flights[0]!
  const revised = createSurveyCampaign(diagonal).flights[0]!
  expect(revised.ownedSimulator.deadlineMs).toBe(old.ownedSimulator.deadlineMs + 500)
  expect(revised.estimatedSeconds).toBe(old.estimatedSeconds + 0.5)
  expect(revised.requiredWh).toBeCloseTo(old.requiredWh + diagonalSettings.power.hoverW / 7200, 10)
  const power = { ...settings.power, availableWh: 11.66 }
  expect(createSurveyCampaign({ ...legacy, power }).flights).toHaveLength(1)
  const split = createSurveyCampaign({ ...diagonal, power })
  expect(split.flights).toHaveLength(2)
  for (const flight of split.flights) expect(flight.requiredWh).toBeLessThan(split.usableWhPerFlight)
  expect(() => createSurveyCampaign({ ...diagonal, deadlineModel: 500 })).toThrow('deadlineModel')
  expect(() => createSurveyCampaign({ ...diagonal, deadlineModel: 'ignore-contact' })).toThrow('deadlineModel')
})

test('the diagonal VGA route lands only after continuous ground contact with the separate dwell budget', () => {
  const run = simulateSurvey({ config: importSurveyField(diagonalSettings, field), seconds: 120, sortie: 1 })
  expect(run.status).toBe('completed')
  expect(run.reason).toBe('landed')
  expect(run.boardNeutral).toBe(true)
  expect(run.captures).toHaveLength(54)
  expect(run.mission.tasks.at(-1)).toMatchObject({ kind: 'land', timeoutMs: 6834 })
  const rows = run.trace.rows
  const first = rows.findLastIndex(row => !row.observation.onGround) + 1
  expect(first).toBeGreaterThan(0)
  expect(rows.at(-1)!.observation.nowMs - rows[first - 1]!.observation.nowMs).toBe(500)
  expect(rows.slice(first).every(row => row.observation.onGround)).toBe(true)
}, 60000)
