import { expect, test } from 'bun:test'
import { createInspectionPlan } from '../../resources/functions/drone/inspection/planner'
import { exampleInspectionConfig } from '../../resources/functions/drone/inspection/fixtures'
import { examplePowerLineFlight, validatePowerLineFlightConfig } from '../../resources/functions/drone/inspection/power-line-flight'
import { exampleSurveyConfig } from '../../resources/functions/drone/mapping/fixtures'
import { createSurveyPlan } from '../../resources/functions/drone/mapping/planner'
import { expectPlainRecordAsGiven } from '../../resources/functions/drone/shared/plain-data'

/** The same data with every object's keys the other way round. */
function reversed<T>(value: T): T {
  if (Array.isArray(value)) return value.map(reversed) as T
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reversed(item)])) as T
}
const without = (config: object, ...keys: string[]) => JSON.stringify(Object.fromEntries(Object.entries(config).filter(([key]) => !keys.includes(key))))

// Digests in saved recordings cover these settings as JSON. A plan that reorders them would make older ones fail.
test('plans keep the key order of the settings they were given', () => {
  for (const change of [<T>(value: T) => value, reversed]) {
    const survey = change(exampleSurveyConfig()), inspection = change(exampleInspectionConfig()), line = change(examplePowerLineFlight())
    // The camera has its own rules for how it returns its calibration.
    expect(without(createSurveyPlan(survey).config, 'calibration')).toBe(without(survey, 'calibration'))
    expect(without(createInspectionPlan(inspection).config, 'calibration')).toBe(without(inspection, 'calibration'))
    const { config } = validatePowerLineFlightConfig(line)
    expect(JSON.stringify([config.joints, config.power])).toBe(JSON.stringify([line.joints, line.power]))
  }
})

test('a copied record keeps its order and still refuses missing, extra and computed fields', () => {
  const refuse = () => { throw new TypeError('refused') }
  expect(Object.keys(expectPlainRecordAsGiven({ b: 1, a: 2 }, ['a', 'b'], refuse))).toEqual(['b', 'a'])
  for (const value of [null, [], { a: 1 }, { a: 1, c: 2 }, { a: 1, b: 2, c: 3 }, { a: 1, get b() { return 2 } }, new Map()]) expect(() => expectPlainRecordAsGiven(value, ['a', 'b'], refuse)).toThrow('refused')
})
