import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fullStillFixture, nadirStillFixture } from '../../scripts/qualify-full-still'
import { pestHash } from '../../resources/functions/drone/agriculture/pests'
import { checkCaptures, readCaptureSchedule } from '../../resources/functions/drone/mapping/check-captures'
import { importSurveyField } from '../../resources/functions/drone/mapping/field'
import { createSurveyCampaign } from '../../resources/functions/drone/mapping/planner'
import { captureSlot } from '../../resources/functions/drone/mapping/scheduled-capture'
import { planFieldCaptures, prepareFieldCaptures } from '../../resources/functions/drone/mapping/survey-capture'
import settings from '../../examples/field-stills.json'

const field = readFileSync('examples/field-plot.geojson', 'utf8')
const lens = JSON.stringify(nadirStillFixture())
const plan = (overrides: object) => planFieldCaptures(JSON.stringify({ ...settings, ...overrides }), field, lens)

test('the planner numbers every camera station in lane order and splits the same geometry at fresh pack boundaries', () => {
  const { assessment, survey } = plan({})
  expect(assessment).toMatchObject({ counts: [80], physicalFlightEnabled: false, cadenceVerified: false, nominalIntervalMs: 5484,
    summary: { photos: 80, samples: 4096, edgeSamples: 128, missed: 0, singleView: 0, lanes: 5 } })
  expect(assessment.summary.simulatorBlockers).toContain('camera')
  expect(assessment.summary.simulatorBlockers).toContain('combined-image-budget')
  const split = plan({ power: { ...settings.power, availableWh: 35 } })
  expect(split.assessment.counts).toEqual([32, 16, 32])
  const full = JSON.parse(survey), limited = JSON.parse(split.survey)
  expect(limited.features.length).toBe(80)
  for (const [i, row] of limited.features.entries()) {
    expect(row.geometry).toEqual(full.features[i].geometry)
    expect(row.properties.lane).toBe('lane-' + (Math.floor(i / 16) + 1))
    expect(row.properties.station).toBe(1 + i % 16)
    expect(row.properties.localNedM[2]).toBe(-12)
  }
  expect(limited.features[32].properties).toMatchObject({ flight: 2, slot: 1, directory: 'flight-2-slot-1' })
  expect(full.features[0].geometry.coordinates).toEqual([-.000071864, -.00022609])
  expect(plan({ crosshatch: true }).assessment.counts).toEqual([101, 70])
})

test('a full still schedule keeps independent raw, energy, coverage, calibration and total visit limits', () => {
  expect(() => createSurveyCampaign(importSurveyField({ ...settings, ...nadirStillFixture() }, field))).toThrow('raw images')
  expect(() => plan({ power: { ...settings.power, availableWh: 15 } })).toThrow('energy')
  expect(() => plan({ altitudeAglM: 4 })).toThrow('640 photos')
  expect(() => plan({ overlap: { front: .1, side: .1 } })).toThrow('two planned views')
  expect(() => plan({ calibration: {} })).toThrow('without calibration')
  expect(() => planFieldCaptures(JSON.stringify(settings), field, JSON.stringify(fullStillFixture()))).toThrow('nadir')
  expect(() => plan({ simulatorSplit: true })).toThrow()
})

test('a changed station file blocks the checker and the camera before reservation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'field-schedule-'))
  try {
    const calibration = join(root, 'lens.json'), visit = join(root, 'visit')
    writeFileSync(calibration, lens)
    const receipt = await prepareFieldCaptures('examples/field-stills.json', 'examples/field-plot.geojson', calibration, visit)
    const path = join(visit, 'schedule.json'), survey = join(visit, 'survey.geojson')
    const schedule = await readCaptureSchedule(path, receipt.scheduleSha256)
    expect(schedule.surveySha256).toBe(pestHash(readFileSync(survey)))
    expect(receipt.fieldSha256).toBe(pestHash(field))
    expect(schedule.slots.length).toBe(80)
    const report = await checkCaptures(path, receipt.scheduleSha256)
    expect(report.problems.at(-1)).toMatchObject({ flight: 1, slot: 80, status: 'absent' })
    writeFileSync(survey, readFileSync(survey, 'utf8').replace('lane-1', 'lane-9'))
    let connected = false
    await expect(captureSlot(path, receipt.scheduleSha256, '1', '1', undefined, async () => {
      connected = true
      throw new Error('Unexpected camera startup')
    })).rejects.toThrow()
    expect(connected).toBe(false)
    expect(existsSync(join(visit, 'flight-1-slot-1.receipt.json'))).toBe(false)
    await expect(checkCaptures(path, receipt.scheduleSha256)).rejects.toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})
