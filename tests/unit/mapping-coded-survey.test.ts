import { expect, test } from 'bun:test'
import { codedSurvey } from '../../resources/functions/drone/mapping/coded-survey'
import { registerPlane } from '../../resources/functions/drone/mapping/registration'
import { faces, render } from '../../scripts/coded-survey-fixture'

test('all reference codes survive rotations and remain unavailable for registration', () => {
  for (let degrees = 0; degrees < 360; degrees += 15) {
    const scan = codedSurvey(render(faces, degrees * Math.PI / 180))
    expect(scan.registrationAllowed).toBe(false)
    expect(scan.duplicates).toEqual([])
    expect(scan.readings).toHaveLength(32)
    for (const { code, x, y } of scan.readings) {
      expect(Math.hypot(x - (code * 80 + 40), y - 40)).toBeLessThan(1.5)
    }
    expect(() => registerPlane({ control: scan.readings.slice(0, 4), checks: scan.readings.slice(4) }, 2560, 80, 20)).toThrow()
  }
})

test('duplicates, invalid masks, border loss and indistinct cells cannot authorize assignment', () => {
  const scan = codedSurvey(render([faces[9]!, faces[2]!, faces[9]!]))
  expect(scan.duplicates).toEqual([9])
  expect(scan.registrationAllowed).toBe(false)
  const image = render([faces[3]!])
  image.data[4 * (40 * 80 + 40) + 3] = 0
  expect(codedSurvey(image).readings).toEqual([])
  expect(() => codedSurvey({ ...image, width: 81 })).toThrow('RGBA')
  for (const mode of ['glare', 'occluded', 'blur'] as const) {
    const result = codedSurvey(render(faces, 0, mode))
    expect(result.registrationAllowed).toBe(false)
    const observed = result.readings.map(p => [Math.floor(p.x / 80), p.code])
    expect(observed).toEqual(mode === 'occluded' ? [[3, 23], [9, 9], [14, 14]] : [])
  }
})

test('quantify valid substitutions after a single damaged cell', () => {
  let substitutions = 0
  for (const shift of [6, 7, 8, 11, 12, 13, 16, 17, 18]) {
    const scan = codedSurvey(render(faces.map(face => face ^ (1 << shift))))
    expect(scan.registrationAllowed).toBe(false)
    for (const p of scan.readings) {
      const original = Math.floor(p.x / 80)
      if (p.code !== original) {
        expect(p.oneCellAlternatives).toContain(original)
        substitutions++
      }
    }
  }
  expect(substitutions).toBe(42)
})
