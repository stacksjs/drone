import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nadirStillFixture } from '../../scripts/qualify-full-still'
import { piMeasurements, piSeriesMonitor } from '../../resources/functions/drone/agriculture/pi-health'
import { verifySeriesHealth } from '../../resources/functions/drone/mapping/bench-series'
import { benchConcerns, benchSurvey, surveyThroughput } from '../../resources/functions/drone/mapping/bench-survey'
import { prepareFieldCaptures } from '../../resources/functions/drone/mapping/survey-capture'

function frame(startedMs: number, offset = 10, delay = 90, clockUncertaintyMs = 1) {
  return { startedMs, issuedAtMs: startedMs + 1, capturedAtMs: startedMs + offset, receivedAtMs: startedMs + offset + 1,
    finishedMs: startedMs + delay, clockUncertaintyMs, jpegBytes: 512 }
}

test('measure startup through sync and budget both uncertainty bounds at exposure gaps', () => {
  const result = surveyThroughput([frame(0), frame(90, 18)], 100)
  expect(result).toEqual({ intervalMs: 100, worstCycleMs: 90, cycleSlot: 1, worstExposureGapUpperMs: 100,
    gapEndingSlot: 2, marginMs: 0, withinInterval: true, elapsedMs: 180 })
  expect(surveyThroughput([frame(0), frame(90, 18, 90, 1.001)], 100).withinInterval).toBe(false)
  expect(surveyThroughput([frame(0), frame(90, 10, 101)], 100)).toMatchObject({
    cycleSlot: 2, worstCycleMs: 101, worstExposureGapUpperMs: 92, marginMs: -1, withinInterval: false,
  })
  expect(surveyThroughput([frame(0), frame(90), frame(205)], 100)).toMatchObject({
    gapEndingSlot: 3, worstExposureGapUpperMs: 117, marginMs: -17, withinInterval: false,
  })
})

test('reject partial, ambiguous, overlapping or nonmonotonic observations', () => {
  expect(() => surveyThroughput([frame(0)], 100)).toThrow()
  expect(() => surveyThroughput([frame(0), frame(90)], 0)).toThrow()
  for (const row of [frame(89), frame(90, 0), frame(90, 90), frame(90, 10, 88, -1),
    frame(90, 10, 88, 6), frame(90, 10, Infinity), frame(90, NaN)])
    expect(() => surveyThroughput([frame(0), row], 100)).toThrow()
  expect(() => surveyThroughput([frame(0, 89, 90, 3), frame(90, 2)], 100)).toThrow()
})

test('unsafe or incomplete bench inputs create no visit and reserve no field exposures', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bench-plan-'))
  try {
    const lens = join(root, 'lens.json'), visit = join(root, 'field'), output = join(root, 'bench')
    writeFileSync(lens, JSON.stringify(nadirStillFixture()))
    const receipt = await prepareFieldCaptures('examples/field-stills.json', 'examples/field-plot.geojson', lens, visit)
    const run = (flight: string, frames: string) => benchSurvey(join(visit, 'schedule.json'), receipt.scheduleSha256, flight, frames, output)
    for (const [flight, count] of [['1', '0'], ['1', '1'], ['1', '81'], ['2', '2'], ['1', '02'], ['1', '2.5']] as const)
      await expect(run(flight, count)).rejects.toThrow()
    writeFileSync(join(visit, 'lens.json'), '{}')
    await expect(run('1', '2')).rejects.toThrow('Unexpected bench lens')
    expect(existsSync(output)).toBe(false)
    expect(existsSync(join(visit, 'flight-1-slot-1.receipt.json'))).toBe(false)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('replay health samples and keep firmware warnings even for a complete, fast batch', () => {
  let sequence = 0
  const monitor = piSeriesMonitor('Raspberry Pi 5 Model B Rev 1.0', () => ({
    ...piMeasurements(sequence++ === 2 ? 65536 : 0, 51, 5.02),
    memory: { totalKiB: 900000, availableKiB: 200000, swapTotalKiB: 0, swapFreeKiB: 0, cmaTotalKiB: null, cmaFreeKiB: null },
  }), () => sequence)
  for (let slot = 0; slot <= 2; slot++) monitor.sample(slot)
  const health = monitor.finish(2)
  verifySeriesHealth(health, 2)
  const timing = surveyThroughput([frame(0), frame(90)], 100)
  expect(benchConcerns(timing, 2, 2, health)).toEqual(['firmware-history'])
  expect(() => verifySeriesHealth({ ...health, reviewRequired: false }, 2)).toThrow()
  expect(() => verifySeriesHealth(health, 3)).toThrow()
  health.samples[1]!.memory!.availableKiB--
  expect(() => verifySeriesHealth(health, 2)).toThrow()
})
