import { expect, test } from 'bun:test'
import { checkSurvey, surveyFiles } from '../../scripts/farm-memory-survey'

const maps = { manifestSha256: surveyFiles['maps/manifest.json'], unknownPixels: 0, checkpoints: { repeatedLocations: 3 } }
const review = {
  surveySha256: surveyFiles['scout/survey.csv'], source: 'synthetic', alignment: { passed: true },
  currentAlerts: 1, pending: 1, unknownCells: 0, pestVerified: false, treatmentAuthorized: false,
  registration: { manifestSha256: maps.manifestSha256, verifiedFiles: 18, physicalAccuracyVerified: false },
}
const report = { timeline: [
  { patches: [{ cells: [40, 41, 52, 53] }] },
  { patches: [{ cells: [40, 41, 42, 43, 52, 53, 54, 55] }] },
] }

test('a growing synthetic patch requires one field check and cannot authorize treatment', () => {
  checkSurvey(maps, review, report)
  for (const change of [{ pending: 0 }, { pestVerified: true }, { treatmentAuthorized: true },
    { source: 'field' }, { registration: { ...review.registration, physicalAccuracyVerified: true } }])
    expect(() => checkSurvey(maps, { ...review, ...change }, report)).toThrow()
})

test('matching alert counts cannot hide an unrelated map, failed registration or shifted patch', () => {
  for (const change of [{ manifestSha256: '0'.repeat(64) }, { unknownPixels: 1 }, { checkpoints: { repeatedLocations: 2 } }])
    expect(() => checkSurvey({ ...maps, ...change }, review, report)).toThrow()
  for (const change of [{ alignment: { passed: false } }, { unknownCells: 1 },
    { registration: { ...review.registration, manifestSha256: '0'.repeat(64) } },
    { registration: { ...review.registration, verifiedFiles: 17 } }])
    expect(() => checkSurvey(maps, { ...review, ...change }, report)).toThrow()
  const shifted = structuredClone(report)
  shifted.timeline[1]!.patches[0]!.cells[7] = 56
  expect(() => checkSurvey(maps, review, shifted)).toThrow()
})
