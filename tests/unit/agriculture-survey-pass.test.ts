import { expect, test } from 'bun:test'
import { observeSurveyPass } from '../../resources/functions/drone/drivers/survey-pass'

const sample = (metre: number) => ({ north: 0.1, east: 11.5 - metre, down: -11.8 })

test('a synthetic pass records one independent observation per metre and reports deviations', () => {
  const track = observeSurveyPass()
  for (let i = 0; i < 24; i++) {
    track.record(1 + i, i * 500, sample(i))
    track.record(1 + i, i * 500 + 10, sample(i + 1))
  }
  const result = track.finish()
  expect(result.samples).toBe(24)
  expect(result.metres.map(s => s.east)).toEqual(Array.from({ length: 24 }, (_, i) => 11.5 - i))
  expect(result.maxGapMs).toBe(500)
  expect(result.maxCrossTrackM).toBe(0.1)
  expect(result.maxAltitudeErrorM).toBeCloseTo(0.2, 6)
  result.metres.length = 0
  expect(track.finish().metres.length).toBe(24)
})

test('endpoint-only, skipped or replayed observations cannot certify a complete pass', () => {
  for (const mode of ['endpoints', 'skip', 'replay']) {
    const track = observeSurveyPass()
    for (let i = 0; i < 24; i++) {
      if ((mode === 'endpoints' && i > 0 && i < 23) || (mode === 'skip' && i === 8)) continue
      track.record(mode === 'replay' && i === 8 ? i : i + 1, i * 25, sample(i))
    }
    expect(() => track.finish()).toThrow('Missing survey metre')
  }
})

test('invalid ordering, stale measurements and excessive deviations stop the pass', () => {
  const track = observeSurveyPass()
  track.record(3, 200, sample(0))
  expect(() => track.record(2, 400, sample(1))).toThrow()
  expect(() => track.record(4, 199, sample(1))).toThrow()
  expect(() => track.record(4, 1201, sample(1))).toThrow()
  for (const patch of [{ north: 1 }, { east: -13 }, { down: -10 }, { north: NaN }])
    expect(() => observeSurveyPass().record(1, 10, { ...sample(0), ...patch })).toThrow()
})

test('the retained firmware run covers each metre westbound and ends disarmed near home', async () => {
  const run = await Bun.file(new URL('../../docs/arducopter-sitl-survey-pass.json', import.meta.url)).json()
  expect(run.evidence).toBe('arducopter-sitl-guided-survey-pass')
  expect(run.lane.id).toBe('lane-17')
  expect(run.lane.lengthM).toBe(24)
  expect(run.observations.metres).toHaveLength(24)
  expect(run.observations.samples).toBeGreaterThanOrEqual(24)
  expect(run.observations.maxGapMs).toBeLessThanOrEqual(1000)
  expect(run.observations.maxCrossTrackM).toBeLessThan(1)
  expect(run.observations.maxAltitudeErrorM).toBeLessThan(1)
  let previous = -1
  for (const [index, point] of run.observations.metres.entries()) {
    expect(point.metre).toBe(index)
    expect(Math.floor(12 - point.east)).toBe(index)
    expect(Math.abs(point.north)).toBeLessThanOrEqual(run.observations.maxCrossTrackM)
    expect(Math.abs(point.down + 12)).toBeLessThanOrEqual(run.observations.maxAltitudeErrorM)
    expect(point.elapsedMs).toBeGreaterThan(previous)
    expect(point.elapsedMs).toBeLessThanOrEqual(run.pass.elapsedMs)
    previous = point.elapsedMs
  }
  expect(run.landed.armed).toBe(false)
  expect(run.landed.mode).toBe('land')
  const { north, east, down } = run.landed.position
  expect(Math.hypot(north, east)).toBeLessThan(1)
  expect(Math.abs(down)).toBeLessThan(1)
  expect(run.photosCaptured).toBe(0)
  expect(run.hardwareValidated).toBe(false)
})
