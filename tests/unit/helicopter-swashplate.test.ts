import { expect, test } from 'bun:test'
import { allocateSwashplate, ccpm120Swashplate, createHelicopterProfile, createSwashplateServos, mixSwashplate, unmixSwashplate } from '../../resources/functions/drone/vehicles/helicopter'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'

const head = ccpm120Swashplate

test('the 120 degree head mixes collective and cyclic onto three servos and back', () => {
  // Collective moves every servo together.
  for (const n of mixSwashplate(head, [0.1, 0, 0])) expect(n).toBeCloseTo(0.1, 12)
  // Forward cyclic lowers the two front servos by half and raises the rear servo by the full amount.
  const forward = mixSwashplate(head, [0, 0.1, 0])
  expect(forward[0]).toBeCloseTo(-0.05, 12)
  expect(forward[1]).toBeCloseTo(-0.05, 12)
  expect(forward[2]).toBeCloseTo(0.1, 12)
  // Right cyclic lowers the right front servo, raises the left one and leaves the rear servo alone.
  const right = mixSwashplate(head, [0, 0, 0.1])
  expect(right[0]).toBeCloseTo(0.1 * Math.sin(Math.PI / 3), 12)
  expect(right[1]).toBeCloseTo(-0.1 * Math.sin(Math.PI / 3), 12)
  expect(right[2]).toBeCloseTo(0, 12)
  for (const command of [[0.09, 0.04, -0.03], [-0.05, -0.15, 0.15], [0.22, 0.1, 0.1]] as const) {
    const back = unmixSwashplate(head, mixSwashplate(head, command))
    for (let i = 0; i < 3; i++) expect(back[i]).toBeCloseTo(command[i]!, 12)
  }
  // A phase advance rotates the cyclic onto other servos without changing the round trip.
  const advanced = { ...head, phaseRad: Math.PI / 12 }
  expect(unmixSwashplate(advanced, mixSwashplate(advanced, [0.1, 0.05, 0]))[1]).toBeCloseTo(0.05, 12)
  expect(() => mixSwashplate({ ...head, servoAzimuthsRad: [0, Math.PI, 0] }, [0, 0, 0])).toThrow()
  expect(() => mixSwashplate({ ...head, servoLimitsRad: [0.3, 0.1] }, [0, 0, 0])).toThrow()
  expect(() => createSwashplateServos({ ...head, servoRateRadS: 0 })).toThrow()
  expect(() => allocateSwashplate(head, [Number.NaN, 0, 0])).toThrow()
})

test('allocation keeps collective and scales the cyclic inside the servo throw', () => {
  const tight = { ...head, servoLimitsRad: [-0.05, 0.16] as const }
  const free = allocateSwashplate(tight, [0.05, 0.02, 0.01])
  expect(free.cyclicScale).toBe(1)
  expect(free.achieved[1]).toBeCloseTo(0.02, 12)
  // The rear servo would pass its upper stop: the cyclic shrinks along its own direction, collective stays.
  const limited = allocateSwashplate(tight, [0.12, 0.1, 0.05])
  expect(limited.cyclicScale).toBeGreaterThan(0)
  expect(limited.cyclicScale).toBeLessThan(1)
  expect(limited.achieved[0]).toBeCloseTo(0.12, 12)
  expect(limited.achieved[2] / limited.achieved[1]).toBeCloseTo(0.5, 9)
  expect(Math.max(...limited.servosRad)).toBeCloseTo(0.16, 12)
  // Collective outside the throw on its own is clamped and the cyclic is dropped.
  const clamped = allocateSwashplate(tight, [0.2, 0.05, 0])
  expect(clamped.collectiveClamped).toBe(true)
  expect(clamped.cyclicScale).toBe(0)
  expect(clamped.achieved[0]).toBeCloseTo(0.16, 12)
  // The slew limit holds each servo to its declared rate from its last position.
  const servos = createSwashplateServos(head)
  servos.step([0, 0, 0], 0)
  const slewed = servos.step([0.2, 0, 0], 20)
  expect(slewed.rateLimited).toBe(true)
  for (const n of slewed.servosRad) expect(n).toBeCloseTo(0.04, 12)
  expect(() => servos.step([0, 0, 0], 10)).toThrow()
})

test('flying through the head is exact without slew, and the declared servos change the flight a little', () => {
  const base = runVehicleSimulation(createHelicopterProfile('nominal'), { scenario: 'nominal', seconds: 60 })
  const deviation = (run: typeof base) => Math.max(...base.path.slice(0, run.path.length).map((r, i) => Math.hypot(...[0, 1, 2].map(k => r.truthPositionM[k]! - run.path[i]!.truthPositionM[k]!))))
  const exact = runVehicleSimulation(createHelicopterProfile('nominal', { swashplate: { ...head, servoRateRadS: null } }), { scenario: 'nominal', seconds: 60 })
  expect(exact.status).toBe('completed')
  expect(deviation(exact)).toBeLessThan(1e-6)
  const declared = runVehicleSimulation(createHelicopterProfile('nominal', { swashplate: head }), { scenario: 'nominal', seconds: 60 })
  expect(declared.status).toBe('completed')
  expect(deviation(declared)).toBeGreaterThan(0.01)
  expect(deviation(declared)).toBeLessThan(0.2)
  const tight = runVehicleSimulation(createHelicopterProfile('nominal', { swashplate: { ...head, servoLimitsRad: [-0.05, 0.16] } }), { scenario: 'nominal', seconds: 60 })
  expect(tight.status).toBe('completed')
  expect(Math.max(...tight.path.map(r => r.actuators[0]!))).toBeLessThanOrEqual(0.16 + 1e-12)
}, 120000)
