import { expect, test } from 'bun:test'
import { cargoDeliverySummary, simulateCargoDelivery } from '../../resources/functions/drone/cargo/delivery'
import { createRigidBody } from '../../resources/functions/drone/controls/physics'
import { createMultirotorPlant } from '../../resources/functions/drone/vehicles/multirotor/profile'
import { createElectricalMultirotorPlant, multirotorElectricalLoad, multirotorMaximumSourceW } from '../../resources/functions/drone/vehicles/multirotor/power'

const example = await Bun.file('examples/cargo-delivery.json').json()
const deliver = (massKg: number) => cargoDeliverySummary(simulateCargoDelivery({ configuration: { ...structuredClone(example), load: { massKg, forwardM: 0 } } }))

test('a heavier parcel costs more energy until it is released, and nothing extra afterwards', () => {
  const [light, heavy] = [deliver(.05), deliver(.25)]
  for (const run of [light!, heavy!]) {
    expect(run).toMatchObject({ status: 'completed', demonstrationMatched: true, energy: { electricalModel: true, measured: false } })
    expect(run.energy.modeled.usedWh!).toBeLessThan(run.energy.worstCaseRequiredWh)
  }
  expect(heavy!.energy.modeled.meanUnloadedW! / light!.energy.modeled.meanUnloadedW!).toBeCloseTo(1, 1)
  // Hover power follows weight to the 1.5. The fixed 12 W auxiliary load does not.
  const hover = (kg: number) => multirotorElectricalLoad(Array.from({ length: 4 }, () => kg * 9.80665 / 4))
  const ratio = heavy!.energy.modeled.meanLoadedW! / light!.energy.modeled.meanLoadedW!
  expect(Math.abs(ratio - hover(1.75) / hover(1.55))).toBeLessThan(.02)
}, 60_000)

test('the pack integrates its own reported power and cuts the motors before it can run empty', () => {
  const plant = createElectricalMultirotorPlant(createMultirotorPlant(createRigidBody({ positionM: [0, 0, -5] })), .05)
  let used = 0, state = plant.snapshot(), cutAt = -1
  for (let step = 0; step < 2000; step++) {
    state = plant.step([5, 5, 5, 5], .004, { windMps: [0, 0, 0], currentMps: [0, 0, 0] })
    const now = state.details.batteryEnergyUsedWh as number
    expect(now).toBeGreaterThanOrEqual(used)
    expect(now).toBeLessThanOrEqual(.05)
    // The last step can only take what is left.
    if (now < .05) expect((now - used) * 3600 / .004).toBeCloseTo(state.details.batterySourcePowerW as number, 1)
    used = now
    if (state.details.batteryCutoff && cutAt < 0) cutAt = step
    if (cutAt >= 0 && step > cutAt + 200) break
  }
  expect(cutAt).toBeGreaterThan(0)
  expect([0, 1, 2, 3].every(i => (state.details[`motor${i}N`] as number) < .01)).toBe(true)
  expect(multirotorMaximumSourceW).toBeLessThanOrEqual(600)
})

test('combined moderate navigation errors still deliver inside the receiver', () => {
  const run = simulateCargoDelivery({ scenario: 'navigation-degraded' })
  expect(cargoDeliverySummary(run)).toMatchObject({ status: 'completed', demonstrationMatched: true, delivery: { outcome: 'received' } })
  const worst = Math.max(...run.runtime.path.map(row => row.positionM ? Math.hypot(...row.positionM.map((n, i) => n - row.truthPositionM[i]!)) : 0))
  const clean = simulateCargoDelivery().runtime.path
  // The errors must really reach the estimator, or this would repeat the nominal case.
  expect(worst).toBeGreaterThan(1.5 * Math.max(...clean.map(row => row.positionM ? Math.hypot(...row.positionM.map((n, i) => n - row.truthPositionM[i]!)) : 0)))
}, 60_000)

test('navigation that becomes unusable over the site never requests or performs a release', () => {
  const run = simulateCargoDelivery({ scenario: 'navigation-unusable' })
  expect(cargoDeliverySummary(run)).toMatchObject({ status: 'blocked', demonstrationMatched: true, release: null, delivery: { outcome: 'not-released', requestedAtMs: null }, mission: { taskId: 'site', reason: 'task-timeout' } })
  expect(run.finalLoad.properties.totalMassKg).toBe(1.6)
  expect(run.runtime.board.actuators).toEqual([0, 0, 0, 0])
}, 60_000)
