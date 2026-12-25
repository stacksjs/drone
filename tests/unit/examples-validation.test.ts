import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stayNorth } from '../../examples/custom-behavior'
import { planAerialApplication, validateApplicationConfig } from '../../resources/functions/drone/application/planner'

const examplesDir = join(import.meta.dir, '../../examples')

describe('repository examples validation', () => {
  test('application-sprayer.json and application-spreader.json validate cleanly under the application planner', () => {
    for (const file of ['application-sprayer.json', 'application-spreader.json']) {
      const parsed = validateApplicationConfig(JSON.parse(readFileSync(join(examplesDir, file), 'utf8')))
      expect(parsed.localRequirements.status).toBe('unqualified')
      expect(parsed.routeM.length).toBeGreaterThanOrEqual(2)
    }
  })

  test('application-aerial-water.json plans cleanly under the aerial application planner', () => {
    const parsed = planAerialApplication(JSON.parse(readFileSync(join(examplesDir, 'application-aerial-water.json'), 'utf8')))
    expect(parsed.config.id).toBe('aerial-inert-water')
    expect(parsed.aircraft.tankCapacityL).toBeGreaterThan(0)
  })

  test('examples/custom-behavior.ts produces bounded velocity commands toward the northern offset', () => {
    expect(stayNorth.name).toBe('stay-north')
    const velocity = stayNorth.velocity({
      nowMs: 1000,
      telemetry: {
        armed: true,
        mode: 'guided',
        batteryPercent: 80,
        position: { north: 0, east: 0, down: -10 },
        velocity: { north: 0, east: 0, down: 0 },
        positionHealthy: true,
        receivedAtMs: 1000,
      },
      target: {
        id: 't1',
        position: { north: 0, east: 0, down: 0 },
        headingRadians: 0,
        confidence: 1,
        accuracyMeters: 0.5,
        receivedAtMs: 1000,
      },
    })
    expect(velocity.north).toBeCloseTo(6, 6)
    expect(velocity.east).toBeCloseTo(0, 6)
    expect(velocity.down).toBeCloseTo(-1, 6)
  })
})
