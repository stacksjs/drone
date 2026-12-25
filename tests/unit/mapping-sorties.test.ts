import { describe, expect, test } from 'bun:test'
import { exampleSurveyConfig } from '../../resources/functions/drone/mapping/fixtures'
import { createSurveyPlan } from '../../resources/functions/drone/mapping/planner'
import { partitionStillVisit, partitionSurvey, surveyFlightSeconds, SurveyLaneBudgetError, surveyStorage } from '../../resources/functions/drone/mapping/sorties'

describe('mapping sorties partitioning and budget checks', () => {
  test('surveyFlightSeconds preserves deterministic addition order and landing dwell', () => {
    expect(surveyFlightSeconds(20, 3, 2000)).toBeCloseTo(20 + 16 + 12, 9)
    expect(surveyFlightSeconds(20, 2, 6000)).toBeCloseTo(20 + 16 + 12, 9)
  })

  test('partitionSurvey produces valid multi-flight partitions when energy per flight is constrained', () => {
    const plan = createSurveyPlan(exampleSurveyConfig())
    const constrained = {
      ...plan,
      config: { ...plan.config, power: { availableWh: 6, hoverW: 250, reservePercent: 25 } },
    }
    const result = partitionSurvey(constrained)
    expect(result.evidence).toBe('planned-only')
    expect(result.physicalFlightEnabled).toBe(false)
    expect(result.flights.length).toBeGreaterThanOrEqual(2)
    expect(result.coverage.coveredFraction).toBeGreaterThan(0)
    expect(result.flights.every(f => f.requiredWh <= result.usableWhPerFlight + 1e-9)).toBe(true)
  })

  test('partitionSurvey throws SurveyLaneBudgetError when a single lane exceeds usable energy', () => {
    const plan = createSurveyPlan(exampleSurveyConfig())
    const tiny = {
      ...plan,
      config: { ...plan.config, power: { availableWh: 0.1, hoverW: 1500, reservePercent: 50 } },
    }
    expect(() => partitionSurvey(tiny)).toThrow(SurveyLaneBudgetError)
  })

  test('partitionStillVisit rejects non-still or synthetic survey configs', () => {
    const plan = createSurveyPlan(exampleSurveyConfig())
    expect(() => partitionStillVisit(plan)).toThrow('Expected a full still bench survey')
  })

  test('surveyStorage rejects incompatible camera dimensions for preview series storage', () => {
    const plan = createSurveyPlan(exampleSurveyConfig())
    expect(() => surveyStorage(plan, {
      version: 1,
      evidence: 'declared-bench',
      frameBytes: 1024,
      indexBytes: 512,
      maxCycleMs: 500,
      photoLimit: 200,
      freeBytes: 100 * 1024 * 1024,
      reserveBytes: 10 * 1024 * 1024,
    })).toThrow()
  })
})
